const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { createDecisionArbiter } = require("../../services/presence-core/src/engine/decision-arbiter.js");
const { evaluatePolicy } = require("../../services/presence-core/src/engine/policy-engine.js");

const fixturePath = path.join(__dirname, "../fixtures/presence-core-cases.json");
const cases = JSON.parse(fs.readFileSync(fixturePath, "utf8"));

test("presence core baseline cases from fixture", () => {
  for (const c of cases) {
    if (c.policyInput) {
      const out = evaluatePolicy(c.policyInput);
      if (c.expect?.candidateEquals) {
        assert.equal(out.candidate, c.expect.candidateEquals, `${c.id}: candidate=${out.candidate}`);
      }
      if (c.expect?.candidateOneOf) {
        assert.ok(c.expect.candidateOneOf.includes(out.candidate), `${c.id}: candidate=${out.candidate}`);
      }
      continue;
    }

    const arb = createDecisionArbiter(c.arbiterConfig || {});
    if (c.arbiterInput) {
      const out = arb.decide({ ...c.arbiterInput, nowMs: 1000 });
      assert.equal(out.apply, c.expect.apply, `${c.id}: apply mismatch`);
      if (c.expect.blockedReason) {
        assert.equal(out.blockedReason, c.expect.blockedReason, `${c.id}: blockedReason mismatch`);
      }
      continue;
    }

    if (Array.isArray(c.arbiterSequence)) {
      for (const step of c.arbiterSequence) {
        const out = arb.decide({ ...step.input, nowMs: step.nowMs });
        assert.equal(out.apply, step.expect.apply, `${c.id}: apply mismatch at step`);
        if (step.expect.blockedReason) {
          assert.equal(out.blockedReason, step.expect.blockedReason, `${c.id}: blockedReason mismatch at step`);
        }
        if (step.markApplied && out.apply) {
          arb.markApplied(out.action, out.signature, step.nowMs);
        }
      }
    }
  }
});
