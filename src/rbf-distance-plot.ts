import Chart from "chart.js/auto";
import {
    analyzeRbfDistance,
    RbfDistanceAnalysis,
} from "./rbf-distance-analysis";
import { RbfFitConfig, RbfFitResult } from "./rbf";
import { RayMarchingConfig, StepStrategy } from "./experiment";
import { LipschitzGrid, lookupLipschitzBound } from "./lipschitz-grid";

interface PlotPoint {
    x: number;
    y: number;
}

export interface DistancePlotCapture {
    plotImage: string;
    distancePlot: {
        sampleCount: number;
        aboveLineCount: number;
        belowLineCount: number;
        meanAbsoluteError: number | null;
    };
}

export class RbfDistancePlot {
    static createForExport(config: RayMarchingConfig): RbfDistancePlot {
        const canvas = document.createElement("canvas");
        canvas.width = 1000;
        canvas.height = 750;
        return new RbfDistancePlot(canvas, document.createElement("span"), config, false);
    }

    private readonly chart: Chart<"scatter" | "line", PlotPoint[]>;
    private finishAnalysis?: () => void;
    private analysisFit?: RbfFitResult;
    private analysis?: RbfDistanceAnalysis;
    private lipschitzGrid?: LipschitzGrid;
    private rayMarchingConfig: RayMarchingConfig;

    constructor(
        canvas: HTMLCanvasElement,
        private readonly statusElement: HTMLElement,
        rayMarchingConfig: RayMarchingConfig,
        responsive = true,
    ) {
        this.rayMarchingConfig = { ...rayMarchingConfig };
        this.chart = new Chart<"scatter" | "line", PlotPoint[]>(canvas, {
            type: "scatter",
            data: {
                datasets: [
                    {
                        label: "Amostras",
                        data: [],
                        pointBackgroundColor: "rgba(255, 255, 255, 0.42)",
                        pointBorderWidth: 0,
                        pointRadius: 1,
                    },
                    {
                        type: "line",
                        label: "Distância Ideal",
                        data: [],
                        borderColor: "#fb7185",
                        borderWidth: 1.5,
                        pointRadius: 0,
                    },
                ],
            },
            options: {
                responsive,
                devicePixelRatio: responsive ? undefined : 1,
                maintainAspectRatio: false,
                animation: false,
                parsing: false,
                normalized: true,
                events: [],
                plugins: {
                    legend: {
                        labels: {
                            color: "rgba(255, 255, 255, 0.75)",
                        },
                    },
                },
                scales: {
                    x: {
                        type: "linear",
                        min: 0,
                        title: {
                            display: true,
                            text: "tamanho do passo",
                            color: "rgba(255, 255, 255, 0.8)",
                        },
                        ticks: {
                            color: "rgba(255, 255, 255, 0.65)",
                        },
                        grid: {
                            color: "rgba(255, 255, 255, 0.12)",
                        },
                    },
                    y: {
                        type: "linear",
                        min: 0,
                        title: {
                            display: true,
                            text: "Distância",
                            color: "rgba(255, 255, 255, 0.8)",
                        },
                        ticks: {
                            color: "rgba(255, 255, 255, 0.65)",
                        },
                        grid: {
                            color: "rgba(255, 255, 255, 0.12)",
                        },
                    },
                },
            },
        });
    }

    setAnalysis(analysis: RbfDistanceAnalysis): void {
        this.analysis = analysis;
    }

    exportCurrentAnalysis(
        fit: RbfFitResult,
        config: RayMarchingConfig,
        lipschitzGrid?: LipschitzGrid,
    ): DistancePlotCapture {
        if (fit !== this.analysisFit) {
            throw new Error("Experiment resources changed. Click Capture Metrics again.");
        }
        this.finishAnalysis?.();
        if (!this.analysis) throw new Error("The distance analysis is not ready.");
        const plot = RbfDistancePlot.createForExport(config);
        try {
            plot.setAnalysis(this.analysis);
            plot.updateStepStrategy(config, lipschitzGrid);
            return plot.exportCapture();
        } finally {
            plot.destroy();
        }
    }

    exportCapture(): DistancePlotCapture {
        const points = this.chart.data.datasets[0].data;
        let aboveLineCount = 0;
        let belowLineCount = 0;
        let absoluteErrorSum = 0;
        for (const { x, y } of points) {
            if (x < y) aboveLineCount++;
            if (x > y) belowLineCount++;
            absoluteErrorSum += Math.abs(x - y);
        }

        const source = this.chart.canvas;
        const image = document.createElement("canvas");
        image.width = source.width;
        image.height = source.height;
        const context = image.getContext("2d");
        if (!context) {
            throw new Error("Could not create the plot export canvas.");
        }
        context.fillStyle = "#1e2028";
        context.fillRect(0, 0, image.width, image.height);
        context.drawImage(source, 0, 0);
        return {
            plotImage: image.toDataURL("image/png"),
            distancePlot: {
                sampleCount: points.length,
                aboveLineCount,
                belowLineCount,
                meanAbsoluteError: points.length ? absoluteErrorSum / points.length : null,
            },
        };
    }

    destroy(): void {
        this.chart.destroy();
    }

    scheduleAnalysis(
        fit: RbfFitResult,
        config: RbfFitConfig,
        lipschitzGrid?: LipschitzGrid,
    ): void {
        const configSnapshot = { ...config };
        this.analysisFit = fit;
        this.analysis = undefined;
        this.lipschitzGrid = lipschitzGrid;
        this.statusElement.textContent = "Calculating...";

        const finishAnalysis = () => {
            if (this.finishAnalysis !== finishAnalysis) return;
            const analysis = analyzeRbfDistance(fit, configSnapshot);
            this.finishAnalysis = undefined;
            this.setAnalysis(analysis);
            this.updateChart(analysis);
        };
        this.finishAnalysis = finishAnalysis;
        requestAnimationFrame(() => {
            window.setTimeout(() => {
                try {
                    finishAnalysis();
                } catch (error) {
                    console.error("Distance analysis failed", error);
                }
            }, 0);
        });
    }

    updateStepStrategy(
        config: RayMarchingConfig,
        lipschitzGrid?: LipschitzGrid,
    ): void {
        this.rayMarchingConfig = { ...config };
        this.lipschitzGrid = lipschitzGrid;
        if (this.analysis) {
            this.updateChart(this.analysis);
        }
    }

    private updateChart(analysis: RbfDistanceAnalysis): void {
        if (
            this.rayMarchingConfig.strategy ===
                StepStrategy.cellLocalLipschitz &&
            !this.lipschitzGrid
        ) {
            this.chart.data.datasets[0].label = this.stepDatasetLabel();
            for (const dataset of this.chart.data.datasets) {
                dataset.data = [];
            }
            this.statusElement.textContent = "Lipschitz grid unavailable";
            this.chart.update("none");
            return;
        }

        this.updateStatus(analysis);
        const points = analysis.samples.map((sample) => ({
            x: this.calculateStep(sample),
            y: sample.dist,
        }));
        let axisMaximum = 2;
        // for (const point of points) {
        //     axisMaximum = Math.max(axisMaximum, point.x, point.y);
        // }
        // axisMaximum = axisMaximum > 0 ? axisMaximum * 1.05 : 1;

        this.chart.data.datasets[0].label = this.stepDatasetLabel();
        this.chart.data.datasets[0].data = points;
        this.chart.data.datasets[1].data =
            points.length > 0
                ? [
                      { x: 0, y: 0 },
                      { x: axisMaximum, y: axisMaximum },
                  ]
                : [];
        this.chart.options.scales!.x!.max = axisMaximum;
        this.chart.options.scales!.y!.max = axisMaximum;
        this.chart.update("none");
    }

    private calculateStep(
        sample: RbfDistanceAnalysis["samples"][number],
    ): number {
        const { strategy, correctionLinear, correctionPower, epsilon } =
            this.rayMarchingConfig;
        let baseStep = sample.rbf;
        switch (strategy) {
            case StepStrategy.gradient:
                baseStep /= Math.max(sample.gradientMagnitude, 0.01);
                break;
            case StepStrategy.cellLocalLipschitz:
                if (this.lipschitzGrid) {
                    baseStep /= lookupLipschitzBound(
                        sample.position,
                        this.lipschitzGrid,
                    );
                }
                break;
            case StepStrategy.stepTracing:
                return 0.01;
        }

        const flooredBase = Math.max(baseStep, epsilon);
        if (correctionLinear === 1 && correctionPower === 1) {
            return flooredBase;
        }
        return Math.max(
            correctionLinear * Math.pow(flooredBase, correctionPower),
            epsilon,
        );
    }

    private stepDatasetLabel(): string {
        switch (this.rayMarchingConfig.strategy) {
            case StepStrategy.naive:
                return "Campo RBF";
            case StepStrategy.gradient:
                return "Gradiente global";
            case StepStrategy.cellLocalLipschitz:
                return "Lipschitz local";
            case StepStrategy.stepTracing:
                return "Passo fixo";
        }
    }

    private updateStatus(analysis: RbfDistanceAnalysis): void {
        if (analysis.zeroCrossingCount === 0) {
            this.statusElement.textContent = `${analysis.gridSampleCount.toLocaleString()} samples · no zero crossings`;
            return;
        }

        this.statusElement.textContent =
            `${analysis.gridSampleCount.toLocaleString()} amostras · ` +
            `${analysis.elapsedMilliseconds.toFixed(1)} ms`;
    }
}
