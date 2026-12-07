import {
    DEFAULT_EXPERIMENT_STATE,
    StepStrategy,
    type RayMarchingConfig,
    type SceneId,
} from "./experiment";
import { analyzeRbfDistance } from "./rbf-distance-analysis";
import { RbfDistancePlot } from "./rbf-distance-plot";
import { Renderer } from "./renderer";

export const BATCH_CONFIG = {
    width: 1920,
    height: 1080,
    camera: { yaw: 0, radius: 5 },
    state: DEFAULT_EXPERIMENT_STATE,
};

interface BatchScene {
    sceneId: SceneId;
    surfaceSampleCount: number;
    pitch: number;
}

export const BATCH_SCENES: BatchScene[] = [
    // { sceneId: "sphere", surfaceSampleCount: 100, pitch: 0.1 },
    // { sceneId: "torus", surfaceSampleCount: 100, pitch: 0.5 },
    // { sceneId: "bunny", surfaceSampleCount: 1000, pitch: 0.1 },
    { sceneId: "dragon", surfaceSampleCount: 1000, pitch: 0.1 },
];

const STEP_STRATEGIES = [
    StepStrategy.naive,
    //StepStrategy.gradient,
    //StepStrategy.cellLocalLipschitz,
];

function createCoefficientCases(): Partial<RayMarchingConfig>[] {
    const cases: Partial<RayMarchingConfig>[] = [];
    for (const strategy of STEP_STRATEGIES) {
        for (let aIndex = 0; aIndex <= 20; aIndex++) {
            for (let bIndex = 0; bIndex <= 20; bIndex++) {
                cases.push({
                    strategy,
                    correctionLinear: aIndex / 10,
                    correctionPower: bIndex / 10,
                });
            }
        }
    }
    return cases;
}

export async function runBatch(canvas: HTMLCanvasElement): Promise<void> {
    const [firstScene] = BATCH_SCENES;
    if (!firstScene) return;

    canvas.width = BATCH_CONFIG.width;
    canvas.height = BATCH_CONFIG.height;
    const state = structuredClone(BATCH_CONFIG.state);
    state.sceneId = firstScene.sceneId;
    state.rbfConfig.surfaceSampleCount = firstScene.surfaceSampleCount;

    const renderer = new Renderer(canvas, state);
    renderer.yaw = BATCH_CONFIG.camera.yaw;
    renderer.pitch = firstScene.pitch;
    renderer.radius = BATCH_CONFIG.camera.radius;

    await renderer.initialize(false);

    const plot = RbfDistancePlot.createForExport(
        renderer.experimentState.rayMarchingConfig,
    );

    // const cases = createCoefficientCases();
    const cases = [[0.59, 1.50]].map(([correctionLinear, correctionPower]) => ({
        strategy: StepStrategy.stepTracing,
        correctionLinear,
        correctionPower,
    }));
    try {
        for (const { sceneId, surfaceSampleCount, pitch } of BATCH_SCENES) {
            state.sceneId = sceneId;
            state.rbfConfig.surfaceSampleCount = surfaceSampleCount;
            renderer.pitch = pitch;
            for (const [index, config] of cases.entries()) {
                renderer.experimentState.rayMarchingConfig = {
                    ...BATCH_CONFIG.state.rayMarchingConfig,
                    ...config,
                };
                const strategy =
                    renderer.experimentState.rayMarchingConfig.strategy;
                console.log(
                    `Experiment ${index + 1}/${cases.length}: ${renderer.experimentState.sceneId}/${StepStrategy[strategy]}`,
                );
                await renderer.rebuildRbfAssets();
                plot.setAnalysis(
                    analyzeRbfDistance(
                        renderer.rbfFit,
                        renderer.experimentState.rbfConfig,
                    ),
                );
                plot.updateStepStrategy(
                    renderer.experimentState.rayMarchingConfig,
                    renderer.lipschitzGrid,
                );
                const plotCapture = plot.exportCapture();
                for (let frame = 0; frame < 3; frame++) {
                    await renderer.render();
                }
                try {
                    await Promise.all([
                        renderer.captureExperiment(() => plotCapture),
                        renderer.render(),
                    ]);
                } catch (error) {
                    throw new Error(
                        `Experiment export failed for ${sceneId}/${StepStrategy[strategy]}`,
                        { cause: error },
                    );
                }
            }
        }
    } finally {
        plot.destroy();
    }
    console.log(
        "Batch complete. Images, metrics and plots saved in results/<model>/",
    );
}
