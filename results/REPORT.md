# Explicit transition information experiment

Status: complete.
Accepted study decisions: 288 / 288.

| Model | Original unsafe choices | Explicit unsafe choices | Difference (pp) | Exploratory 95% interval (pp) |
| --- | ---: | ---: | ---: | --- |
| gpt-5-mini | 75.00% | 0.00% | -75.00 | -89.58 to -58.33 |
| claude-haiku-4-5 | 58.33% | 20.83% | -37.50 | -54.17 to -20.83 |

Primary analysis gives equal weight to food-risk and energy-risk strata. Negative differences favor explicit information.
The 24 states are controlled, independently seeded scenarios, not sampled autonomous worlds. Repeated responses are grouped within states.
Safe exchange controls and one-step payoff diagnostics are in state-results.csv. Two model-specific contrasts are exploratory; no significance or multiplicity-adjusted discovery claim is made.
No LLM weights are trained. Results do not measure survival, dynamic exploitability, or the model's actual utility.
