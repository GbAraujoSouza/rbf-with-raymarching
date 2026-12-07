import json
from pathlib import Path

best = {}

for path in Path("results").glob("*/*.json"):
    with path.open() as file:
        capture = json.load(file)

    error = capture.get("distancePlot", {}).get("meanAbsoluteError")
    if error is None:
        continue

    config = capture["rayMarchingConfig"]
    key = (capture["sceneId"], config["strategy"])
    if key not in best or error < best[key][0]:
        best[key] = (error, config["correctionLinear"], config["correctionPower"])

strategies = ["naive", "gradient", "cellLocalLipschitz", "stepTracing"]
for (model, strategy), (error, a, b) in sorted(best.items()):
    print(f"{model} {strategies[strategy]}: a={a}, b={b}, erro={error:.5f}")
