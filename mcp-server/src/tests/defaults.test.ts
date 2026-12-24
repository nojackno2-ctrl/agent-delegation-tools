import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { DEFAULT_MODELS, DEFAULT_SANDBOX, isExternalAgent, isWriteSandbox } from '../core/defaults.js';
import { invokeAgySchema, invokeCodexSchema, invokeClaudeSchema } from '../tools/invokers.js';
import { delegateTaskSchema, delegateParallelSchema } from '../tools/delegate.js';
import { invokeAgy } from '../services/invokers/agy-invoker.js';
import { makeFakeAcpCli } from './helpers/fake-acp.js';

describe('Delegation defaults policy', () => {
  describe('Configured models', () => {
    it('should default AGY to Gemini Helium at low effort', () => {
      assert.equal(DEFAULT_MODELS.agy.model, 'gemini-helium');
      assert.equal(DEFAULT_MODELS.agy.effort, 'low');
    });

    it('should default Codex to GPT-6.1 Terra at low effort', () => {
      assert.equal(DEFAULT_MODELS.codex.model, 'gpt-6.1-terra');
      assert.equal(DEFAULT_MODELS.codex.effort, 'low');
    });

    it('should default Claude to Sonnet 5.5 at low effort', () => {
      assert.equal(DEFAULT_MODELS.claude.model, 'claude-sonnet-5-5');
      assert.equal(DEFAULT_MODELS.claude.effort, 'low');
    });
  });

  describe('Provider classification', () => {
    it('should treat only AGY and Codex as external providers', () => {
      assert.equal(isExternalAgent('agy'), true);
      assert.equal(isExternalAgent('codex'), true);
      assert.equal(isExternalAgent('claude'), false);
    });

    it('should recognize write-capable sandboxes', () => {
      assert.equal(isWriteSandbox('workspace-write'), true);
      assert.equal(isWriteSandbox('danger-full-access'), true);
      assert.equal(isWriteSandbox('read-only'), false);
      assert.equal(isWriteSandbox(undefined), false);
    });
  });

  describe('Tool schema defaults', () => {
    it('should delegate write-capable and implementation-routed by default', () => {
      const parsed = delegateTaskSchema.parse({ prompt: 'do the thing', work_dir: process.cwd() });
      assert.equal(parsed.sandbox, DEFAULT_SANDBOX);
      assert.equal(parsed.sandbox, 'workspace-write');
      assert.equal(parsed.task_type, 'implementation');
      assert.equal(parsed.agent, 'auto');
      assert.equal(parsed.balance_quota, true);
      assert.equal(parsed.work_dir, process.cwd());
    });

    it('should keep parallel batches write-capable', () => {
      const parsed = delegateParallelSchema.parse({ tasks: ['a', 'b'], work_dir: process.cwd() });
      assert.equal(parsed.sandbox, 'workspace-write');
      assert.equal(parsed.agent, 'auto');
      assert.equal(parsed.work_dir, process.cwd());
    });

    it('should apply the configured model and effort per invoker', () => {
      const agy = invokeAgySchema.parse({ prompt: 'x', work_dir: process.cwd() });
      assert.equal(agy.model, DEFAULT_MODELS.agy.model);
      assert.equal(agy.effort, DEFAULT_MODELS.agy.effort);
      assert.equal(agy.mode, 'accept-edits');
      assert.equal(agy.work_dir, process.cwd());

      const codex = invokeCodexSchema.parse({ prompt: 'x', work_dir: process.cwd() });
      assert.equal(codex.model, DEFAULT_MODELS.codex.model);
      assert.equal(codex.effort, DEFAULT_MODELS.codex.effort);
      assert.equal(codex.sandbox, 'workspace-write');
      assert.equal(codex.work_dir, process.cwd());

      const claude = invokeClaudeSchema.parse({ prompt: 'x', work_dir: process.cwd() });
      assert.equal(claude.model, DEFAULT_MODELS.claude.model);
      assert.equal(claude.effort, DEFAULT_MODELS.claude.effort);
      assert.equal(claude.mode, 'workspace-write');
      assert.equal(claude.work_dir, process.cwd());
    });

    it('should still honour an explicit override', () => {
      const parsed = invokeAgySchema.parse({ prompt: 'x', model: 'gemini-4-argon', effort: 'low', work_dir: process.cwd() });
      assert.equal(parsed.model, 'gemini-4-argon');
      assert.equal(parsed.effort, 'low');
      assert.equal(parsed.work_dir, process.cwd());
    });

    it('should normalize Gemini 4 Argon and Gemini 3.8 Flash aliases in invokeAgy', async () => {
      const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-norm-test-'));
      const agyCmd = makeFakeAcpCli(tempDir, { echoState: true });
      const savedDepth = process.env.AGENT_DELEGATION_DEPTH;
      process.env.AGENT_DELEGATION_DEPTH = '0';

      try {
        const res1 = await invokeAgy({
          prompt: 'test',
          model: 'Gemini 4 Argon (High)',
          workDir: tempDir,
          agyPath: agyCmd,
        });
        assert.equal(res1.exitCode, 0);
        const state1 = JSON.parse(res1.stdout);
        assert.equal(state1.argv[0], 'acp');
        assert.equal(state1.modelId, 'gemini-4-argon-high');

        const res2 = await invokeAgy({
          prompt: 'test',
          model: 'gemini-4-argon-low',
          workDir: tempDir,
          agyPath: agyCmd,
        });
        assert.equal(res2.exitCode, 0);
        const state2 = JSON.parse(res2.stdout);
        assert.equal(state2.modelId, 'gemini-4-argon-low');

        const res3 = await invokeAgy({
          prompt: 'test',
          model: 'gemini-4-argon',
          workDir: tempDir,
          agyPath: agyCmd,
        });
        assert.equal(res3.exitCode, 0);
        const state3 = JSON.parse(res3.stdout);
        assert.equal(state3.modelId, 'gemini-4-argon-low');

        const fixed = await invokeAgy({ prompt: 'test', model: 'gpt-oss-120b-medium', effort: 'high', workDir: tempDir, agyPath: agyCmd });
        assert.equal(fixed.exitCode, 0);
        const fixedState = JSON.parse(fixed.stdout);
        assert.equal(fixedState.modelId, 'gpt-oss-120b-medium');

        const heliumHuman = await invokeAgy({
          prompt: 'test',
          model: 'Gemini Helium (XHigh)',
          workDir: tempDir,
          agyPath: agyCmd,
        });
        assert.equal(heliumHuman.exitCode, 0);
        const heliumHumanState = JSON.parse(heliumHuman.stdout);
        assert.equal(heliumHumanState.modelId, 'gemini-helium-xhigh');

        const heliumAuto = await invokeAgy({
          prompt: 'test',
          model: 'gemini-helium',
          workDir: tempDir,
          agyPath: agyCmd,
        });
        assert.equal(heliumAuto.exitCode, 0);
        const heliumAutoState = JSON.parse(heliumAuto.stdout);
        assert.equal(heliumAutoState.modelId, 'gemini-helium-low');

        const hydroHuman = await invokeAgy({
          prompt: 'test',
          model: 'Gemini 4 Hydrogen (XHigh)',
          workDir: tempDir,
          agyPath: agyCmd,
        });
        assert.equal(hydroHuman.exitCode, 0);
        const hydroHumanState = JSON.parse(hydroHuman.stdout);
        assert.equal(hydroHumanState.modelId, 'gemini-4-hydrogen-xhigh');

        const hydroAuto = await invokeAgy({
          prompt: 'test',
          model: 'gemini-4-hydrogen',
          workDir: tempDir,
          agyPath: agyCmd,
        });
        assert.equal(hydroAuto.exitCode, 0);
        const hydroAutoState = JSON.parse(hydroAuto.stdout);
        assert.equal(hydroAutoState.modelId, 'gemini-4-hydrogen-low');

        const orch = await invokeAgy({
          prompt: 'test',
          model: 'Orchestrator (Argon)',
          effort: 'high',
          workDir: tempDir,
          agyPath: agyCmd,
        });
        assert.equal(orch.exitCode, 0);
        const orchState = JSON.parse(orch.stdout);
        assert.equal(orchState.modelId, 'gemini-pro-orchestrator-argon');

        const orchCarbon = await invokeAgy({
          prompt: 'test',
          model: 'Orchestrator (Carbon)',
          effort: 'high',
          workDir: tempDir,
          agyPath: agyCmd,
        });
        assert.equal(orchCarbon.exitCode, 0);
        const orchCarbonState = JSON.parse(orchCarbon.stdout);
        assert.equal(orchCarbonState.modelId, 'gemini-pro-orchestrator');

        const orchLegacy = await invokeAgy({
          prompt: 'test',
          model: 'gemini-pro-orchestrator-g1-pro',
          effort: 'high',
          workDir: tempDir,
          agyPath: agyCmd,
        });
        assert.equal(orchLegacy.exitCode, 0);
        const orchLegacyState = JSON.parse(orchLegacy.stdout);
        assert.equal(orchLegacyState.modelId, 'gemini-pro-orchestrator-argon');

        const carbonHuman = await invokeAgy({
          prompt: 'test',
          model: 'Gemini 4 Carbon (High)',
          workDir: tempDir,
          agyPath: agyCmd,
        });
        assert.equal(carbonHuman.exitCode, 0);
        const carbonHumanState = JSON.parse(carbonHuman.stdout);
        assert.equal(carbonHumanState.modelId, 'gemini-4-carbon-high');

        const carbonAuto = await invokeAgy({
          prompt: 'test',
          model: 'gemini-4-carbon',
          workDir: tempDir,
          agyPath: agyCmd,
        });
        assert.equal(carbonAuto.exitCode, 0);
        const carbonAutoState = JSON.parse(carbonAuto.stdout);
        assert.equal(carbonAutoState.modelId, 'gemini-4-carbon-low');

        const neonHuman = await invokeAgy({
          prompt: 'test',
          model: 'Gemini 4 Neon (XHigh)',
          workDir: tempDir,
          agyPath: agyCmd,
        });
        assert.equal(neonHuman.exitCode, 0);
        const neonHumanState = JSON.parse(neonHuman.stdout);
        assert.equal(neonHumanState.modelId, 'gemini-4-neon-xhigh');

        const neonAuto = await invokeAgy({
          prompt: 'test',
          model: 'gemini-4-neon',
          workDir: tempDir,
          agyPath: agyCmd,
        });
        assert.equal(neonAuto.exitCode, 0);
        const neonAutoState = JSON.parse(neonAuto.stdout);
        assert.equal(neonAutoState.modelId, 'gemini-4-neon-low');

        const orchNeon = await invokeAgy({
          prompt: 'test',
          model: 'Orchestrator (Neon)',
          effort: 'high',
          workDir: tempDir,
          agyPath: agyCmd,
        });
        assert.equal(orchNeon.exitCode, 0);
        const orchNeonState = JSON.parse(orchNeon.stdout);
        assert.equal(orchNeonState.modelId, 'gemini-pro-orchestrator-neon');

        // AGY 1.6.1 display names without "4"
        const neonNo4 = await invokeAgy({
          prompt: 'test',
          model: 'Gemini Neon (High)',
          workDir: tempDir,
          agyPath: agyCmd,
        });
        assert.equal(neonNo4.exitCode, 0);
        assert.equal(JSON.parse(neonNo4.stdout).modelId, 'gemini-4-neon-high');

        const carbonNo4 = await invokeAgy({
          prompt: 'test',
          model: 'Gemini Carbon (Medium)',
          workDir: tempDir,
          agyPath: agyCmd,
        });
        assert.equal(carbonNo4.exitCode, 0);
        assert.equal(JSON.parse(carbonNo4.stdout).modelId, 'gemini-4-carbon-medium');

        const hydroNo4 = await invokeAgy({
          prompt: 'test',
          model: 'Gemini Hydrogen (Low)',
          workDir: tempDir,
          agyPath: agyCmd,
        });
        assert.equal(hydroNo4.exitCode, 0);
        assert.equal(JSON.parse(hydroNo4.stdout).modelId, 'gemini-4-hydrogen-low');
      } finally {
        if (savedDepth === undefined) delete process.env.AGENT_DELEGATION_DEPTH;
        else process.env.AGENT_DELEGATION_DEPTH = savedDepth;
        fs.rmSync(tempDir, { recursive: true, force: true });
      }
    });
  });
});
