# Common Ground information experiment

Two simulation studies examine how residents act when they can share food, take paid work, and invest in a village. The information experiment compares decisions in the same 24 scenarios with and without explicit information about meal timing, energy costs, and wages. The development experiment tests technologies, occupations, and buildings across six pairs of villages.

## Run the recorded experiments offline

Use Node.js 20 or newer and Python 3.11 or newer. The following commands use the included simulator, scenarios, and recorded decisions.

```sh
python restore-states.py
python restore-requests.py
node check.cjs
node check-runner.cjs
node analyze.cjs
python audit-results.py
python -X utf8 extension-study/restore-evidence.py
node extension-study/check.cjs
node extension-study/check-collector.cjs
node extension-study/analyze.cjs
python -X utf8 extension-study/audit.py
```

The information experiment includes 288 main decisions, 12 calibration decisions, and 18 excluded pilot decisions. See [the schedule correction](docs/AMENDMENT.md) and [paired results](results/summary.json). The [development experiment](extension-study/README.md) includes 12 ten-day runs.

The public records use model-family names and omit provider response identifiers. The release manifests verify these public files. Simulation states, actions, treatments, and outcomes retain their original values.

## Optional model collection

The recorded experiments can be replayed without credentials. To use an independently configured OpenAI-compatible server for a new study, set `POLIS_CHAT_URL` to its chat completions URL and optionally supply `POLIS_CHAT_TOKEN` through the environment. The information and development collectors accept `--preflight` for a model availability check. The original studies are complete. Use a separate data directory and registration for new experiments.
