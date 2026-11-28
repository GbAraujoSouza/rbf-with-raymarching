import { mat4, Mat4, vec3, Vec3 } from "wgpu-matrix";
import { createBuiltInRbfFit, RbfFitConfig, type RbfFitResult } from "./rbf";
import screenShaderCode from "./shaders/screen_shader.wgsl";
import computeShaderCode from "./shaders/ray_marching_computer_per_ray.wgsl";
import localCellShaderCode from "./shaders/local_lipschitz_grid.wgsl";
import {
    DEFAULT_EXPERIMENT_STATE,
    ExperimentState,
    RenderBackend,
    StepStrategy,
} from "./experiment";
import {
    SceneUniforms,
    SceneUniformInput,
    UniformInput,
    LocalCellUniform,
    LocalCellUniformInput,
} from "./scene-uniforms";
import { MeshCameraUniformInput, MeshRenderer } from "./mesh-renderer";
import { buildMarchingCubesMesh, ExtractedMesh } from "./mesh";
import { LipschitzGrid, LipschitzGridConfig } from "./lipschitz-grid";
import type { DistancePlotCapture } from "./rbf-distance-plot";

const TIMESTAMP_BUFFER_SIZE = 2 * BigUint64Array.BYTES_PER_ELEMENT;

export class Renderer {
    canvas: HTMLCanvasElement;

    adapter!: GPUAdapter;
    device!: GPUDevice;
    context!: GPUCanvasContext;
    format!: GPUTextureFormat;

    bindGroup!: GPUBindGroup;
    screenBindGroupLayout!: GPUBindGroupLayout;
    pipeline!: GPURenderPipeline;

    computeBindGroup!: GPUBindGroup;
    computeBindGroupLayout!: GPUBindGroupLayout;
    computePipeline!: GPUComputePipeline;

    localCellUniformBuffer!: GPUBuffer;
    localCellBindGroup!: GPUBindGroup;
    localCellBindGroupLayout!: GPUBindGroupLayout;
    localCellComputePipeline!: GPUComputePipeline;

    sceneUniformBuffer!: GPUBuffer;
    positionsBuffer!: GPUBuffer;
    weightsBuffer!: GPUBuffer;
    lipschitzBuffer!: GPUBuffer;
    metricsWorkBuffer!: GPUBuffer;
    metricsResultBuffer!: GPUBuffer;
    timestampQuerySet!: GPUQuerySet;
    timestampResolveBuffer!: GPUBuffer;
    timestampResultBuffer!: GPUBuffer;

    rbfFit!: RbfFitResult;
    lipschitzGrid?: LipschitzGrid;
    private lipschitzGridBuild?: Promise<void>;

    experimentState: ExperimentState;

    gpuTexture!: GPUTexture;
    gpuTextureView!: GPUTextureView;
    sampler!: GPUSampler;

    objectToWorld!: Mat4;
    worldToObject!: Mat4;

    meshRenderer!: MeshRenderer;

    sceneUniform!: UniformInput;
    localCellUniform!: UniformInput;

    yaw: number = 0.0;
    pitch: number = 0.1;
    radius: number = 10;
    readonly target: Vec3 = vec3.fromValues(0, 0, 0);
    readonly fieldOfView: number = Math.PI / 4;

    isPointerDown: boolean = false;
    lastPointerX: number = 0;
    lastPointerY: number = 0;

    lastTime: number = performance.now();
    frameCount: number = 0;
    fps: number = 0;
    fpsElement: HTMLElement | null = null;
    private readonly rbfFitListeners = new Set<
        (fit: RbfFitResult, config: RbfFitConfig) => void
    >();

    private pendingCapture?: {
        getPlotCapture: () => DistancePlotCapture;
        resolve: () => void;
        reject: (error: unknown) => void;
    };
    private appliedRbf?: { sceneId: ExperimentState["sceneId"]; config: RbfFitConfig };
    private appliedGrid?: LipschitzGridConfig & Pick<RbfFitConfig, "kernel" | "gaussianEpsilon">;
    private continuousRendering: boolean = true;

    constructor(
        canvas: HTMLCanvasElement,
        experimentState: ExperimentState = DEFAULT_EXPERIMENT_STATE,
    ) {
        this.canvas = canvas;
        this.experimentState = experimentState;
    }

    rebuildMarchingCubesMesh(): void {
        const fit: RbfFitResult = this.rbfFit;
        const config: RbfFitConfig = this.experimentState.rbfConfig;

        const mesh: ExtractedMesh = buildMarchingCubesMesh(
            fit,
            config,
            this.experimentState.marchingCubesConfig.resolution,
            this.experimentState.marchingCubesConfig.isoValue,
            this.experimentState.marchingCubesConfig.extraPadding,
        );

        this.meshRenderer.setMesh(mesh);
    }

    captureExperiment(getPlotCapture: () => DistancePlotCapture): Promise<void> {
        if (this.experimentState.renderBackend !== RenderBackend.rayMarching) {
            return Promise.reject(new Error("Experiment capture requires Ray Marching."));
        }
        if (this.pendingCapture) {
            return Promise.reject(new Error("An experiment capture is already queued."));
        }
        return new Promise((resolve, reject) => {
            this.pendingCapture = { getPlotCapture, resolve, reject };
        });
    }

    waitForLipschitzGrid(): Promise<void> | undefined {
        return this.lipschitzGridBuild;
    }

    private checkExperimentCapture(): void {
        const { sceneId, rbfConfig, rayMarchingConfig } = this.experimentState;
        const appliedRbf = this.appliedRbf;
        if (appliedRbf?.sceneId !== sceneId ||
            Object.keys(appliedRbf.config).some(
                (key) => appliedRbf.config[key as keyof RbfFitConfig] !== rbfConfig[key as keyof RbfFitConfig],
            )) {
            throw new Error("Click Apply RBF Config before capturing the experiment.");
        }
        if (rayMarchingConfig.strategy === StepStrategy.cellLocalLipschitz) {
            const grid = this.appliedGrid;
            if (this.lipschitzGridBuild || !this.lipschitzGrid ||
                grid?.resolution !== rayMarchingConfig.lipschitzGridResolution ||
                grid.samplesPerAxis !== rayMarchingConfig.lipschitzSamplesPerAxis ||
                grid.kernel !== rbfConfig.kernel || grid.gaussianEpsilon !== rbfConfig.gaussianEpsilon) {
                throw new Error("Click Apply Lipschitz Grid before capturing the experiment.");
            }
        }
    }

    private fitCurrentRbf(): void {
        const { sceneId, rbfConfig: { debugPointRadius: _, ...config } } = this.experimentState;
        this.rbfFit = createBuiltInRbfFit(config, sceneId);
        this.appliedRbf = { sceneId, config };
    }

    createRbfBuffers() {
        this.positionsBuffer = this.device.createBuffer({
            label: "Positions buffer",
            size: this.rbfFit.positions.byteLength,
            usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
        });
        this.weightsBuffer = this.device.createBuffer({
            label: "Weights buffer",
            size: this.rbfFit.weights.byteLength,
            usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
        });

        this.device.queue.writeBuffer(
            this.positionsBuffer,
            0,
            this.rbfFit.positions,
        );
        this.device.queue.writeBuffer(
            this.weightsBuffer,
            0,
            this.rbfFit.weights,
        );
    }

    private createBindGrouplayouts() {
        this.localCellBindGroupLayout = this.device.createBindGroupLayout({
            entries: [
                {
                    binding: 0,
                    visibility: GPUShaderStage.COMPUTE,
                    buffer: { type: "uniform" },
                },
                {
                    binding: 1,
                    visibility: GPUShaderStage.COMPUTE,
                    buffer: { type: "read-only-storage" },
                },
                {
                    binding: 2,
                    visibility: GPUShaderStage.COMPUTE,
                    buffer: { type: "read-only-storage" },
                },
                {
                    binding: 3,
                    visibility: GPUShaderStage.COMPUTE,
                    buffer: { type: "storage" },
                },
            ],
        });

        this.computeBindGroupLayout = this.device.createBindGroupLayout({
            entries: [
                {
                    binding: 0,
                    visibility: GPUShaderStage.COMPUTE,
                    storageTexture: {
                        access: "write-only",
                        format: "rgba8unorm",
                        viewDimension: "2d",
                    },
                },
                {
                    binding: 1,
                    visibility: GPUShaderStage.COMPUTE,
                    buffer: { type: "uniform" },
                },
                {
                    binding: 2,
                    visibility: GPUShaderStage.COMPUTE,
                    buffer: { type: "read-only-storage" },
                },
                {
                    binding: 3,
                    visibility: GPUShaderStage.COMPUTE,
                    buffer: { type: "read-only-storage" },
                },
                {
                    binding: 4,
                    visibility: GPUShaderStage.COMPUTE,
                    buffer: { type: "read-only-storage" },
                },
                {
                    binding: 5,
                    visibility: GPUShaderStage.COMPUTE,
                    buffer: { type: "storage" },
                },
            ],
        });

        this.screenBindGroupLayout = this.device.createBindGroupLayout({
            entries: [
                {
                    binding: 0,
                    visibility: GPUShaderStage.FRAGMENT,
                    sampler: {},
                },
                {
                    binding: 1,
                    visibility: GPUShaderStage.FRAGMENT,
                    texture: {},
                },
            ],
        });
    }

    private createBindGroups() {
        this.localCellBindGroup = this.device.createBindGroup({
            layout: this.localCellBindGroupLayout,
            entries: [
                {
                    binding: 0,
                    resource: { buffer: this.localCellUniformBuffer },
                },
                {
                    binding: 1,
                    resource: { buffer: this.positionsBuffer },
                },
                {
                    binding: 2,
                    resource: { buffer: this.weightsBuffer },
                },
                {
                    binding: 3,
                    resource: { buffer: this.lipschitzBuffer },
                },
            ],
        });

        this.rebuildComputeBindGroup();

        this.bindGroup = this.device.createBindGroup({
            layout: this.screenBindGroupLayout,
            entries: [
                {
                    binding: 0,
                    resource: this.sampler,
                },
                {
                    binding: 1,
                    resource: this.gpuTextureView,
                },
            ],
        });
    }

    async initialize(continuousRendering: boolean = true) {
        this.continuousRendering = continuousRendering;
        await this.setupDevice();

        this.createTextures();
        this.createAssets();

        this.createUniformBuffers();

        this.createTimestampAssets();

        this.createRbfBuffers();

        //Not yet initialized buffer, so start with 1 value
        this.createLipschitzBuffer();
        this.updateLocalCellsUniform();

        this.createSceneMetricsBuffers();

        this.createBindGrouplayouts();

        this.createBindGroups();

        this.createPipelines();

        this.createLocalCellsPipeline();

        await this.rebuildLipschitzGrid();

        if (!continuousRendering) return;

        this.meshRenderer = new MeshRenderer(this.device, this.format);
        this.meshRenderer.initialize();

        // same as createAssets for marching cubes
        this.rebuildMarchingCubesMesh();

        this.setupInteraction();

        const observer = new ResizeObserver((entries) => {
            for (const entry of entries) {
                const canvas: HTMLCanvasElement =
                    entry.target as HTMLCanvasElement;
                const width = entry.contentBoxSize[0].inlineSize;
                const height = entry.contentBoxSize[0].blockSize;
                canvas.width = Math.max(
                    1,
                    Math.min(width, this.device.limits.maxTextureDimension2D),
                );
                canvas.height = Math.max(
                    1,
                    Math.min(height, this.device.limits.maxTextureDimension2D),
                );
            }
        });
        observer.observe(this.canvas);

        requestAnimationFrame(this.render);
    }

    async setupDevice() {
        if (!("gpu" in navigator)) {
            console.log(
                "WebGPU is not available in this browser. Try a recent Chrome, Edge, or Safari Technology Preview.",
            );
            return;
        }

        this.adapter = <GPUAdapter>await navigator.gpu.requestAdapter();

        if (!this.adapter) {
            console.log(
                "The browser supports WebGPU, but no GPU adapter was returned.",
            );
            return;
        }

        this.device = await this.adapter.requestDevice({
            requiredFeatures: ["timestamp-query"],
        });

        const context = this.canvas.getContext(
            "webgpu",
        ) as GPUCanvasContext | null;

        if (!context) {
            console.log("Could not create a WebGPU canvas context.");
            return;
        }
        this.context = context;

        this.format = "bgra8unorm";

        this.context.configure({
            alphaMode: "premultiplied",
            device: this.device,
            format: this.format,
        });
    }

    createLocalCellsPipeline() {
        const localCellComputePipelineLayout = this.device.createPipelineLayout(
            {
                bindGroupLayouts: [this.localCellBindGroupLayout],
            },
        );
        const computeModule = this.device.createShaderModule({
            code: localCellShaderCode,
        });

        this.localCellComputePipeline = this.device.createComputePipeline({
            layout: localCellComputePipelineLayout,
            compute: {
                module: computeModule,
                entryPoint: "main",
            },
        });
    }

    createUniformBuffers(): void {
        const usage = GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST;

        this.sceneUniformBuffer = this.device.createBuffer({
            label: "Scene uniform",
            //size: this.sceneUniform.uniformBytes,
            size: 64 * Float32Array.BYTES_PER_ELEMENT,
            usage: usage,
        });
        this.localCellUniformBuffer = this.device.createBuffer({
            label: "local cell uniform",
            // size: this.localCellUniform.uniformBytes,
            size: 16 * Float32Array.BYTES_PER_ELEMENT,
            usage: usage,
        });
    }

    private createPipelines() {
        const computePipelineLayout = this.device.createPipelineLayout({
            bindGroupLayouts: [this.computeBindGroupLayout],
        });

        const computeModule = this.device.createShaderModule({
            code: computeShaderCode,
        });

        this.computePipeline = this.device.createComputePipeline({
            layout: computePipelineLayout,
            compute: {
                module: computeModule,
                entryPoint: "main",
            },
        });

        const pipelineLayout = this.device.createPipelineLayout({
            bindGroupLayouts: [this.screenBindGroupLayout],
        });

        const shaderModule = this.device.createShaderModule({
            code: screenShaderCode,
        });

        this.pipeline = this.device.createRenderPipeline({
            layout: pipelineLayout,

            vertex: {
                module: shaderModule,
                entryPoint: "vertexMain",
            },

            fragment: {
                module: shaderModule,
                entryPoint: "fragmentMain",
                targets: [{ format: this.format }],
            },

            primitive: {
                topology: "triangle-list",
            },
        });
    }

    createAssets() {
        this.fitCurrentRbf();

        const samplerDescriptor: GPUSamplerDescriptor = {
            addressModeU: "repeat",
            addressModeV: "repeat",
            magFilter: "linear",
            minFilter: "nearest",
            mipmapFilter: "nearest",
            maxAnisotropy: 1,
        };

        this.sampler = this.device.createSampler(samplerDescriptor);
    }

    private createSceneMetricsBuffers() {
        const metricsBufferSize =
            this.canvas.width *
            this.canvas.height *
            3 *
            Float32Array.BYTES_PER_ELEMENT;

        // Three f32 values per pixel: traveled distance, step count, and hit.
        this.metricsWorkBuffer = this.device.createBuffer({
            label: "metrics work buffer",
            size: metricsBufferSize,
            usage:
                GPUBufferUsage.STORAGE |
                GPUBufferUsage.COPY_DST |
                GPUBufferUsage.COPY_SRC,
        });

        this.metricsResultBuffer = this.device.createBuffer({
            label: "metrics result buffer",
            size: metricsBufferSize,
            usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
        });
    }

    private createTextures(): void {
        this.gpuTexture = this.device.createTexture({
            size: {
                width: this.canvas.width,
                height: this.canvas.height,
            },
            format: "rgba8unorm",
            usage:
                GPUTextureUsage.COPY_DST |
                GPUTextureUsage.TEXTURE_BINDING |
                GPUTextureUsage.STORAGE_BINDING,
        });
        this.gpuTextureView = this.gpuTexture.createView();
    }

    private createTimestampAssets(): void {
        this.timestampQuerySet = this.device.createQuerySet({
            type: "timestamp",
            count: 2,
        });
        this.timestampResolveBuffer = this.device.createBuffer({
            label: "Timestamp resolve buffer",
            size: TIMESTAMP_BUFFER_SIZE,
            usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC,
        });
        this.timestampResultBuffer = this.device.createBuffer({
            label: "Timestamp result buffer",
            size: TIMESTAMP_BUFFER_SIZE,
            usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
        });
    }

    private resizeScreenSizedAssets(): void {
        if (
            this.gpuTexture.width === this.canvas.width &&
            this.gpuTexture.height === this.canvas.height
        ) {
            return;
        }

        this.metricsWorkBuffer.destroy();
        this.metricsResultBuffer.destroy();
        this.gpuTexture.destroy();

        this.createTextures();
        this.createSceneMetricsBuffers();

        this.rebuildComputeBindGroup();
        this.bindGroup = this.device.createBindGroup({
            layout: this.screenBindGroupLayout,
            entries: [
                { binding: 0, resource: this.sampler },
                { binding: 1, resource: this.gpuTextureView },
            ],
        });
    }

    render = async () => {
        this.resizeScreenSizedAssets();
        const screenWidth = this.canvas.width;
        const screenHeight = this.canvas.height;
        const now = performance.now();
        this.frameCount++;
        if (now - this.lastTime >= 1000) {
            this.fps = this.frameCount;
            this.frameCount = 0;
            this.lastTime = now;
            if (!this.fpsElement) {
                this.fpsElement = document.getElementById("fps-counter");
            }
            if (this.fpsElement) {
                this.fpsElement.innerText = this.fps.toString();
            }
        }

        this.updateSceneUniforms();
        this.updateLocalCellsUniform();

        const encoder = this.device.createCommandEncoder();

        const capture = this.pendingCapture;
        this.pendingCapture = undefined;

        if (this.experimentState.renderBackend == RenderBackend.rayMarching) {
            const computePass: GPUComputePassEncoder = encoder.beginComputePass(
                {
                    timestampWrites: capture
                        ? {
                              querySet: this.timestampQuerySet,
                              beginningOfPassWriteIndex: 0,
                          }
                        : undefined,
                },
            );
            computePass.setBindGroup(0, this.computeBindGroup);
            computePass.setPipeline(this.computePipeline);
            computePass.dispatchWorkgroups(
                this.canvas.width,
                this.canvas.height,
                1,
            );
            computePass.end();

            const pass = encoder.beginRenderPass({
                colorAttachments: [
                    {
                        view: this.context.getCurrentTexture().createView(),
                        loadOp: "clear",
                        clearValue: [0.984, 0.894, 0.871, 1.0],
                        storeOp: "store",
                    },
                ],
                timestampWrites: capture
                    ? {
                          querySet: this.timestampQuerySet,
                          endOfPassWriteIndex: 1,
                      }
                    : undefined,
            });

            // draw stuff
            pass.setPipeline(this.pipeline);
            pass.setBindGroup(0, this.bindGroup);
            pass.draw(6, 1, 0, 0);

            pass.end();
            if (capture) {
                encoder.resolveQuerySet(
                    this.timestampQuerySet,
                    0,
                    2,
                    this.timestampResolveBuffer,
                    0,
                );
                encoder.copyBufferToBuffer(
                    this.timestampResolveBuffer,
                    this.timestampResultBuffer,
                    TIMESTAMP_BUFFER_SIZE,
                );
                encoder.copyBufferToBuffer(
                    this.metricsWorkBuffer,
                    this.metricsResultBuffer,
                    this.metricsResultBuffer.size,
                );
            }
            const commandBuffer = encoder.finish();
            this.device.queue.submit([commandBuffer]);

            if (capture) {
                try {
                    this.checkExperimentCapture();
                    const plotCapture = capture.getPlotCapture();
                    // Snapshot the canvas and configuration before yielding to GPU readback.
                    const image = this.canvas.toDataURL("image/png");
                    await this.exportExperiment(screenWidth, screenHeight, image, plotCapture);
                    capture.resolve();
                } catch (error) {
                    capture.reject(error);
                }
            }
        } else if (this.experimentState.renderBackend == RenderBackend.marchingCubes) {
            capture?.reject(new Error("Experiment capture requires Ray Marching."));
            this.meshRenderer.resize(this.canvas.width, this.canvas.height);

            const pass = encoder.beginRenderPass({
                colorAttachments: [
                    {
                        view: this.context.getCurrentTexture().createView(),
                        loadOp: "clear",
                        clearValue: [0.984, 0.894, 0.871, 1.0],
                        storeOp: "store",
                    },
                ],
                depthStencilAttachment: {
                    view: this.meshRenderer.depthTextureView,
                    depthClearValue: 1.0,
                    depthLoadOp: "clear",
                    depthStoreOp: "store",
                },
            });

            const uniforms = this.createMeshCameraUniformInput();
            this.meshRenderer.render(pass, uniforms);

            const commandBuffer = encoder.finish();
            this.device.queue.submit([commandBuffer]);
        }

        if (this.continuousRendering) requestAnimationFrame(this.render);
    };

    private async exportExperiment(
        width: number,
        height: number,
        image: string,
        { plotImage, distancePlot }: DistancePlotCapture,
    ) {
        const { sceneId, rbfConfig, rayMarchingConfig } = this.experimentState;
        const config = {
            sceneId,
            rbfConfig: { ...rbfConfig },
            rayMarchingConfig: { ...rayMarchingConfig },
        };
        const metricsBuffer = this.metricsResultBuffer;
        const timestampBuffer = this.timestampResultBuffer;
        let body: string;
        try {
            const mappings = await Promise.allSettled([
                metricsBuffer.mapAsync(GPUMapMode.READ),
                timestampBuffer.mapAsync(GPUMapMode.READ),
            ]);
            for (const mapping of mappings) {
                if (mapping.status === "rejected") throw mapping.reason;
            }
            const metrics = new Float32Array(metricsBuffer.getMappedRange());
            const timestamps = new BigUint64Array(timestampBuffer.getMappedRange());
            const snapshot = {
                width,
                height,
                ...config,
                metricLayout: ["distance", "stepCount", "hit"],
                frameGpuTimeMs: Number(timestamps[1] - timestamps[0]) / 1_000_000,
                metrics: Array.from(metrics),
                distancePlot,
            };
            body = JSON.stringify({ snapshot, image, plotImage });
        } finally {
            if (metricsBuffer.mapState === "mapped") metricsBuffer.unmap();
            if (timestampBuffer.mapState === "mapped") timestampBuffer.unmap();
        }
        const response = await fetch("/write-experiment", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body,
        });
        if (!response.ok) {
            throw new Error(
                `Experiment export failed: ${response.status} ${await response.text()}`,
            );
        }
    }

    /**
     * Setup camera position (eye position)
     * and model - view - projection matrices.
     * Also creates a fixed light
     * @returns MeshCameraUniformInput
     */
    createMeshCameraUniformInput(): MeshCameraUniformInput {
        const eye: Vec3 = vec3.fromValues(
            this.radius * Math.cos(this.pitch) * Math.sin(this.yaw),
            this.radius * Math.sin(this.pitch),
            this.radius * Math.cos(this.pitch) * Math.cos(this.yaw),
        );

        const worldUp: Vec3 = vec3.fromValues(0, 1, 0);
        const view: Mat4 = mat4.lookAt(eye, this.target, worldUp);
        const aspect = this.canvas.width / this.canvas.height;
        const projection: Mat4 = mat4.perspective(
            this.fieldOfView,
            aspect,
            0.1,
            this.experimentState.rayMarchingConfig.maxDistance,
        );

        return {
            viewProjection: mat4.multiply(projection, view),
            model: this.objectToWorld,
            cameraPosition: eye,
            lightPosition: vec3.create(10, 10, 10),
        };
    }

    buildTransformations() {
        this.objectToWorld = mat4.translation(vec3.create(0.0, 0.0, 0.0));
        this.worldToObject = mat4.inverse(this.objectToWorld);
    }

    updateSceneUniforms() {
        this.buildTransformations();

        const eye: Vec3 = vec3.fromValues(
            this.radius * Math.cos(this.pitch) * Math.sin(this.yaw),
            this.radius * Math.sin(this.pitch),
            this.radius * Math.cos(this.pitch) * Math.cos(this.yaw),
        );
        const forward: Vec3 = vec3.create();
        vec3.subtract(this.target, eye, forward);
        vec3.normalize(forward, forward);

        const worldUp: Vec3 = vec3.fromValues(0, 1, 0);
        const right: Vec3 = vec3.create();
        vec3.cross(forward, worldUp, right);
        vec3.normalize(right, right);

        const up: Vec3 = vec3.create();
        vec3.cross(right, forward, up);
        vec3.normalize(up, up);

        const uniformInput: SceneUniformInput = {
            screenWidth: this.canvas.width,
            screenHeight: this.canvas.height,

            sampleCount: this.rbfFit.samples.length,
            debugPoints: this.experimentState.showControlPoints ? 1 : 0,

            cameraPosition: eye,
            cameraForward: forward,
            cameraRight: right,
            cameraUp: up,

            correctionPower:
                this.experimentState.rayMarchingConfig.correctionPower,
            correctionLinear:
                this.experimentState.rayMarchingConfig.correctionLinear,
            maxDistance: this.experimentState.rayMarchingConfig.maxDistance,
            epsilon: this.experimentState.rayMarchingConfig.epsilon,

            gaussianEpsilon: this.experimentState.rbfConfig.gaussianEpsilon,
            debugPointRadius: this.experimentState.rbfConfig.debugPointRadius,
            stepStrategy: this.experimentState.rayMarchingConfig.strategy,
            renderMode: this.experimentState.renderMode,

            lightPosition: vec3.create(10, 10, 10),
            kernelType: this.experimentState.rbfConfig.kernel,

            boxMin: this.rbfFit.boxMin,
            boxMax: this.rbfFit.boxMax,

            worldToObject: this.worldToObject,

            maxSteps: this.experimentState.rayMarchingConfig.maxSteps,
            fieldOfView: this.fieldOfView,
            lipschitzGridDimensions: vec3.create(
                this.experimentState.rayMarchingConfig.lipschitzGridResolution,
                this.experimentState.rayMarchingConfig.lipschitzGridResolution,
                this.experimentState.rayMarchingConfig.lipschitzGridResolution,
            ),
        };

        this.sceneUniform = new SceneUniforms(uniformInput);

        this.device.queue.writeBuffer(
            this.sceneUniformBuffer,
            0,
            this.sceneUniform.data,
        );
    }

    setupInteraction() {
        this.canvas.addEventListener("pointerdown", (event) => {
            this.isPointerDown = true;
            this.lastPointerX = event.clientX;
            this.lastPointerY = event.clientY;
            this.canvas.setPointerCapture(event.pointerId);
        });

        this.canvas.addEventListener("pointermove", (event) => {
            if (!this.isPointerDown) {
                return;
            }

            const deltaX = event.clientX - this.lastPointerX;
            const deltaY = event.clientY - this.lastPointerY;
            const rotationSpeed = 0.01;

            this.yaw -= deltaX * rotationSpeed;
            this.pitch = clamp(
                this.pitch + deltaY * rotationSpeed,
                -1.45,
                1.45,
            );

            this.lastPointerX = event.clientX;
            this.lastPointerY = event.clientY;
        });

        const releasePointer = (event: PointerEvent) => {
            this.isPointerDown = false;
            if (this.canvas.hasPointerCapture(event.pointerId)) {
                this.canvas.releasePointerCapture(event.pointerId);
            }
        };

        this.canvas.addEventListener("pointerup", releasePointer);
        this.canvas.addEventListener("pointerleave", releasePointer);
        this.canvas.addEventListener("pointercancel", releasePointer);
    }

    async rebuildRbfAssets(): Promise<void> {
        this.fitCurrentRbf();

        this.positionsBuffer.destroy();
        this.weightsBuffer.destroy();

        this.positionsBuffer = this.device.createBuffer({
            label: "Positions buffer",
            size: this.rbfFit.positions.byteLength,
            usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
        });
        this.weightsBuffer = this.device.createBuffer({
            label: "Weights buffer",
            size: this.rbfFit.weights.byteLength,
            usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST,
        });

        this.device.queue.writeBuffer(
            this.positionsBuffer,
            0,
            this.rbfFit.positions,
        );
        this.device.queue.writeBuffer(
            this.weightsBuffer,
            0,
            this.rbfFit.weights,
        );

        this.invalidateLipschitzGrid();
        if (
            this.experimentState.rayMarchingConfig.strategy ===
            StepStrategy.cellLocalLipschitz
        ) {
            await this.rebuildLipschitzGrid();
        }
        this.rebuildComputeBindGroup();
        if (
            this.experimentState.renderBackend === RenderBackend.marchingCubes
        ) {
            this.rebuildMarchingCubesMesh();
        }
        this.notifyRbfFitChanged();
    }

    onRbfFitChanged(
        listener: (fit: RbfFitResult, config: RbfFitConfig) => void,
    ): () => void {
        this.rbfFitListeners.add(listener);
        if (this.rbfFit) {
            listener(this.rbfFit, this.experimentState.rbfConfig);
        }
        return () => this.rbfFitListeners.delete(listener);
    }

    private notifyRbfFitChanged(): void {
        for (const listener of this.rbfFitListeners) {
            listener(this.rbfFit, this.experimentState.rbfConfig);
        }
    }

    ensureLipschitzGrid(): Promise<void> {
        return (
            this.lipschitzGridBuild ??
            (this.lipschitzGrid
                ? Promise.resolve()
                : this.rebuildLipschitzGrid())
        );
    }

    updateLocalCellsUniform() {
        const uniformInput: LocalCellUniformInput = {
            boxMin: this.rbfFit.boxMin,
            boxMax: this.rbfFit.boxMax,
            resolution:
                this.experimentState.rayMarchingConfig.lipschitzGridResolution,
            samplesPerAxis:
                this.experimentState.rayMarchingConfig.lipschitzSamplesPerAxis,
            kernelType: this.experimentState.rbfConfig.kernel,
            centerCount: this.rbfFit.samples.length,
            gaussianEpsilon: this.experimentState.rbfConfig.gaussianEpsilon,
        };

        this.localCellUniform = new LocalCellUniform(uniformInput);

        this.device.queue.writeBuffer(
            this.localCellUniformBuffer,
            0,
            this.localCellUniform.data,
        );
    }

    rebuildLipschitzGrid(): Promise<void> {
        const config: LipschitzGridConfig = {
            resolution:
                this.experimentState.rayMarchingConfig.lipschitzGridResolution,
            samplesPerAxis:
                this.experimentState.rayMarchingConfig.lipschitzSamplesPerAxis,
        };
        const { kernel, gaussianEpsilon } = this.experimentState.rbfConfig;
        const boxMin = vec3.clone(this.rbfFit.boxMin);
        const boxMax = vec3.clone(this.rbfFit.boxMax);

        this.lipschitzBuffer.destroy();
        this.createLipschitzBuffer();
        const buffer = this.lipschitzBuffer;
        const readback = this.device.createBuffer({
            label: "Lipschitz readback buffer",
            size: buffer.size,
            usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
        });

        this.createBindGroups();

        this.updateLocalCellsUniform();

        const encoder = this.device.createCommandEncoder();
        const gridPass = encoder.beginComputePass();

        gridPass.setBindGroup(0, this.localCellBindGroup);
        gridPass.setPipeline(this.localCellComputePipeline);

        const dispatchGroupsSize = Math.ceil(config.resolution / 4);
        gridPass.dispatchWorkgroups(
            dispatchGroupsSize,
            dispatchGroupsSize,
            dispatchGroupsSize,
        );

        gridPass.end();
        encoder.copyBufferToBuffer(buffer, 0, readback, 0, buffer.size);

        this.device.queue.submit([encoder.finish()]);

        this.lipschitzGridBuild = readback
            .mapAsync(GPUMapMode.READ)
            .then(() => {
                console.log("Construção das celulas finalizada");
                if (buffer !== this.lipschitzBuffer) {
                    return;
                }

                const values = new Float32Array(
                    readback.getMappedRange().slice(),
                );
                let minimumBound = Infinity;
                let maximumBound = 0;
                for (const value of values) {
                    minimumBound = Math.min(minimumBound, value);
                    maximumBound = Math.max(maximumBound, value);
                }

                this.appliedGrid = { ...config, kernel, gaussianEpsilon };
                this.lipschitzGrid = {
                    nx: config.resolution,
                    ny: config.resolution,
                    nz: config.resolution,
                    boxMin,
                    boxMax,
                    cellSize: vec3.scale(
                        vec3.subtract(boxMax, boxMin),
                        1 / config.resolution,
                    ),
                    values,
                    gradientSampleCount:
                        config.resolution ** 3 * config.samplesPerAxis ** 3,
                    minimumBound,
                    maximumBound,
                };
            })
            .finally(() => {
                readback.unmap();
                readback.destroy();
                if (buffer === this.lipschitzBuffer) {
                    this.lipschitzGridBuild = undefined;
                }
            });
        return this.lipschitzGridBuild;
    }

    private invalidateLipschitzGrid(): void {
        this.lipschitzGrid = undefined;
        this.lipschitzGridBuild = undefined;
        this.lipschitzBuffer.destroy();
        this.createLipschitzBuffer();
    }

    private createLipschitzBuffer(values?: Float32Array<ArrayBuffer>): void {
        if (!values) {
            /*values parameter are optional since at initial buffers creation,
            we do not know the size that will be used */
            values = new Float32Array(
                this.experimentState.rayMarchingConfig
                    .lipschitzGridResolution ** 3,
            );
        }
        this.lipschitzBuffer = this.device.createBuffer({
            label: "Lipschitz buffer",
            size: values.byteLength,
            usage:
                GPUBufferUsage.STORAGE |
                GPUBufferUsage.COPY_DST |
                GPUBufferUsage.COPY_SRC,
        });
        this.device.queue.writeBuffer(this.lipschitzBuffer, 0, values);
    }

    private rebuildComputeBindGroup(): void {
        this.computeBindGroup = this.device.createBindGroup({
            label: "Compute shader bind group",
            layout: this.computeBindGroupLayout,
            entries: [
                {
                    binding: 0,
                    resource: this.gpuTextureView,
                },
                {
                    binding: 1,
                    resource: { buffer: this.sceneUniformBuffer },
                },
                {
                    binding: 2,
                    resource: { buffer: this.positionsBuffer },
                },
                {
                    binding: 3,
                    resource: { buffer: this.weightsBuffer },
                },
                {
                    binding: 4,
                    resource: { buffer: this.lipschitzBuffer },
                },
                {
                    binding: 5,
                    resource: { buffer: this.metricsWorkBuffer },
                },
            ],
        });
    }
}

function clamp(value: number, min: number, max: number) {
    return Math.min(Math.max(value, min), max);
}
