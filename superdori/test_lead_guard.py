import importlib.machinery
import importlib.util
from pathlib import Path

SCRIPT = Path(__file__).resolve().parent / "bin" / "superdori-ensure"
loader = importlib.machinery.SourceFileLoader("superdori_ensure", str(SCRIPT))
spec = importlib.util.spec_from_loader(loader.name, loader)
if spec is None or spec.loader is None:
    raise RuntimeError("cannot load superdori-ensure")
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)


def test_unproven_holds_and_does_not_launch():
    decision, payload = mod.lead_relaunch_decision(None, ["omo", "--session", "/tmp/guess.jsonl"])
    assert decision == "HOLD"
    assert payload == "unproven-lead-session"
    assert "omo" not in payload


def test_mismatch_holds():
    argv = ["omo", "--session", "/sessions/01a21d5e-real.jsonl"]
    decision, payload = mod.lead_relaunch_decision("01a2157e-other", argv)
    assert decision == "HOLD"
    assert payload == "binding-mismatch"


def test_proven_binding_runs_that_argv_only():
    argv = ["omo", "--session", "/sessions/01a21d5e-real.jsonl", "--model", "pinned"]
    decision, payload = mod.lead_relaunch_decision("01a21d5e-real", argv)
    assert decision == "RUN"
    assert payload == argv


def test_live_host_binding_is_unproven():
    assert mod.host_lead_binding() is None
    decision, payload = mod.lead_relaunch_decision(mod.host_lead_binding(), ["omo", "--session", "x"])
    assert decision == "HOLD"
    assert payload == "unproven-lead-session"


if __name__ == "__main__":
    test_unproven_holds_and_does_not_launch()
    test_mismatch_holds()
    test_proven_binding_runs_that_argv_only()
    test_live_host_binding_is_unproven()
    print("PASS 4")
