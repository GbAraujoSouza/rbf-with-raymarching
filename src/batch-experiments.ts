import {
    DEFAULT_EXPERIMENT_STATE,
    StepStrategy,
    type RayMarchingConfig,
    type SceneId,
} from "./experiment";
import { analyzeRbfDistance } from "./rbf-distance-analysis";
import { RbfDistancePlot } from "./rbf-distance-plot";
import { Renderer } from "./renderer";

// Edit the shared scene/RBF settings here, and the ray marching cases below.
export const BATCH_CONFIG = {
    width: 1920,
    height: 1080,
    camera: { yaw: 0, pitch: 0.1, radius: 10 },
    state: DEFAULT_EXPERIMENT_STATE,
};

export const BATCH_CASES: {
    sceneId: SceneId;
    surfaceSampleCount: number;
    cases: Partial<RayMarchingConfig>[];
}[] = [
    // {
    //     sceneId: "sphere",
    //     surfaceSampleCount: 100,
    //     cases: [
    //         {
    //             strategy: StepStrategy.naive,
    //             correctionLinear: 0.65,
    //             correctionPower: 0.75,
    //         },
    //         {
    //             strategy: StepStrategy.gradient,
    //             correctionLinear: 0.59,
    //             correctionPower: 0.97,
    //         },
    //         {
    //             strategy: StepStrategy.cellLocalLipschitz,
    //             correctionLinear: 0.6,
    //             correctionPower: 0.71,
    //         },
    //         { strategy: StepStrategy.stepTracing },
    //     ],
    // },
    // {
    //     sceneId: "torus",
    //     surfaceSampleCount: 100,
    //     cases: [
    //         {
    //             strategy: StepStrategy.naive,
    //             correctionLinear: 0.58,
    //             correctionPower: 1.23,
    //         },
    //         {
    //             strategy: StepStrategy.gradient,
    //             correctionLinear: 0.45,
    //             correctionPower: 0.61,
    //         },
    //         {
    //             strategy: StepStrategy.cellLocalLipschitz,
    //             correctionLinear: 0.68,
    //             correctionPower: 1.11,
    //         },
    //         { strategy: StepStrategy.stepTracing },
    //     ],
    // },
    {
        sceneId: "bunny",
        surfaceSampleCount: 1000,
        cases: [
            {
                strategy: StepStrategy.naive,
                correctionLinear: 0.91,
                correctionPower: 1.11,
            },
            {
                strategy: StepStrategy.naive,
                correctionLinear: 1.0,
                correctionPower: 1.0,
            },
            {
                strategy: StepStrategy.naive,
                correctionLinear: 0.81,
                correctionPower: 1.11,
            },
            {
                strategy: StepStrategy.naive,
                correctionLinear: 1.01,
                correctionPower: 1.11,
            },
            {
                strategy: StepStrategy.naive,
                correctionLinear: 0.91,
                correctionPower: 1.01,
            },
            {
                strategy: StepStrategy.naive,
                correctionLinear: 0.91,
                correctionPower: 1.21,
            },
            // {
            //     strategy: StepStrategy.gradient,
            //     correctionLinear: 0.55,
            //     correctionPower: 1.18,
            // },
            // {
            //     strategy: StepStrategy.cellLocalLipschitz,
            //     correctionLinear: 0.89,
            //     correctionPower: 1.11,
            // },
            // { strategy: StepStrategy.stepTracing },
        ],
    },
    // {
    //     sceneId: "dragon",
    //     surfaceSampleCount: 1000,
    //     cases: [
    //         {
    //             strategy: StepStrategy.naive,
    //             correctionLinear: 0.92,
    //             correctionPower: 1.2,
    //         },
    //         {
    //             strategy: StepStrategy.gradient,
    //             correctionLinear: 0.59,
    //             correctionPower: 1.5,
    //         },
    //         {
    //             strategy: StepStrategy.cellLocalLipschitz,
    //             correctionLinear: 0.73,
    //             correctionPower: 1.24,
    //         },
    //         { strategy: StepStrategy.stepTracing },
    //     ],
    // },
];

export async function runBatch(canvas: HTMLCanvasElement): Promise<void> {
    const [firstScene] = BATCH_CASES;
    if (!firstScene) return;

    canvas.width = BATCH_CONFIG.width;
    canvas.height = BATCH_CONFIG.height;
    const state = structuredClone(BATCH_CONFIG.state);
    state.sceneId = firstScene.sceneId;
    state.rbfConfig.surfaceSampleCount = firstScene.surfaceSampleCount;
    const renderer = new Renderer(canvas, state);
    renderer.yaw = BATCH_CONFIG.camera.yaw;
    renderer.pitch = BATCH_CONFIG.camera.pitch;
    renderer.radius = BATCH_CONFIG.camera.radius;
    await renderer.initialize(false);

    const plot = RbfDistancePlot.createForExport(
        renderer.experimentState.rayMarchingConfig,
    );

    try {
        for (const { sceneId, surfaceSampleCount, cases } of BATCH_CASES) {
            if (
                state.sceneId !== sceneId ||
                state.rbfConfig.surfaceSampleCount !== surfaceSampleCount
            ) {
                state.sceneId = sceneId;
                state.rbfConfig.surfaceSampleCount = surfaceSampleCount;
                await renderer.rebuildRbfAssets();
            }
            plot.setAnalysis(
                analyzeRbfDistance(
                    renderer.rbfFit,
                    renderer.experimentState.rbfConfig,
                ),
            );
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
                if (strategy === StepStrategy.cellLocalLipschitz) {
                    await renderer.rebuildLipschitzGrid();
                }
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
