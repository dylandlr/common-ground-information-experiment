# Common Ground development experiment

Each of six seeds runs for ten days with four residents under two conditions. The baseline uses the core village rules. The development condition adds public projects, specialist occupations and buildings. The treatment and evaluation rules are in [protocol.json](protocol.json).

## Offline reproduction

From the repository root, restore both sets of simulation evidence before running the checks.

```sh
python restore-states.py
python -X utf8 extension-study/restore-evidence.py
node extension-study/check.cjs
node extension-study/check-collector.cjs
node extension-study/analyze.cjs
python -X utf8 extension-study/audit.py
python -X utf8 extension-study/diagnostics.py
```

The [results](results/summary.json) include health and survival per seed and condition. The public evidence bundle contains simulation inputs, actions, request parameters, and world states with public model names. Server response identifiers are omitted.
