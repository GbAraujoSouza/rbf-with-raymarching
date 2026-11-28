import "./styles.css";
import { Renderer } from "./renderer";
import { setupUI } from "./interface";
import { RbfDistancePlot } from "./rbf-distance-plot";
import { StepStrategy } from "./experiment";
import { runBatch } from "./batch-experiments";

const canvas = <HTMLCanvasElement>(
    document.querySelector<HTMLCanvasElement>("#gpu-canvas")
);

if (!canvas) {
    throw new Error("Missing required DOM nodes.");
}

canvas.width = window.innerWidth;
canvas.height = window.innerHeight;

const renderer = new Renderer(canvas);

async function initializeApplication(): Promise<void> {
    if (new URLSearchParams(window.location.search).has("batch")) {
        document.querySelector<HTMLElement>("#config-modal")!.style.display = "none";
        document.querySelector<HTMLElement>("#rbf-distance-panel")!.style.display = "none";
        await runBatch(canvas);
        return;
    }
    await renderer.initialize();

    const plotCanvas = document.querySelector<HTMLCanvasElement>(
        "#rbf-distance-plot",
    );
    const plotStatus = document.querySelector<HTMLElement>(
        "#rbf-distance-status",
    );
    if (!plotCanvas || !plotStatus) {
        throw new Error("Missing required RBF distance plot nodes.");
    }

    const distancePlot = new RbfDistancePlot(
        plotCanvas,
        plotStatus,
        renderer.experimentState.rayMarchingConfig,
    );
    renderer.onRbfFitChanged((fit, config) => {
        distancePlot.scheduleAnalysis(fit, config, renderer.lipschitzGrid);
    });
    setupUI(renderer, () => {
        distancePlot.updateStepStrategy(
            renderer.experimentState.rayMarchingConfig,
            renderer.lipschitzGrid,
        );
    }, async () => {
        const fit = renderer.rbfFit;
        if (renderer.experimentState.rayMarchingConfig.strategy === StepStrategy.cellLocalLipschitz) {
            await renderer.waitForLipschitzGrid();
        }
        const grid = renderer.lipschitzGrid;

        return renderer.captureExperiment(() => {
            if (fit !== renderer.rbfFit || grid !== renderer.lipschitzGrid) {
                throw new Error("Experiment resources changed. Click Capture Metrics again.");
            }
            return distancePlot.exportCurrentAnalysis(
                fit,
                renderer.experimentState.rayMarchingConfig,
                grid,
            );
        });
    });
}

void initializeApplication().catch((error) => {
    console.error("Application stopped:", error);
});
