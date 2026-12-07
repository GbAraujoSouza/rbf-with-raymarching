#!/usr/bin/env bash
set -e

cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
output_dir=metrics-tables
mkdir -p "$output_dir"

for model in sphere torus bunny dragon; do
    npm run compare-metrics -- \
        "metrics_${model}_step.json" \
        "metrics_${model}_naive.json" \
        "metrics_${model}_gradient.json" \
        "metrics_${model}_cell.json" \
        --summary-csv "$output_dir/$model.csv"
done
