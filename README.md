# rbf-raymarching

Minimal WebGPU starter built with TypeScript and webpack.

## Local setup

1. Install Node.js 22 or newer.
2. Install dependencies:

```bash
npm install
```

3. Start the dev server:

```bash
npm run dev
```

4. Open `http://localhost:8000`.

## Batch experiments

1. Edit `BATCH_CONFIG` and `BATCH_SCENES` in `src/batch-experiments.ts`.
   Each scene sets its surface sample count and camera pitch. The sphere and
   torus use 100 samples, and the Bunny and Dragon use 1000. The torus uses pitch
   0.5, and the other models use 0.1.
2. Run `npm run dev` and open `http://localhost:8000/?batch`.
3. Follow progress in the browser console. Execution stops on the first error.

The batch inherits the rendering settings from `DEFAULT_EXPERIMENT_STATE`;
keep its backend set to ray marching. Each scene runs every combination of
`a` and `b` from 0 to 2 in increments of 0.1 for the naive, gradient and
cell-local Lipschitz strategies. This produces 1323 cases per scene.
For each case, the batch rebuilds the RBF, prepares the Lipschitz grid as needed,
recalculates the distance analysis, and renders three warmup frames before
capturing one image and one measurement. Camera settings and resolution stay
fixed across all cases for a scene, and interactive controls are disabled.

Files are saved locally as `results/<model>/<strategy>.png`, `.json`, and
`<strategy>-plot.png` (1000 × 750 px with an opaque dark background), with
strategy names `naive`, `gradient`, `cellLocalLipschitz` or `stepTracing`.
Existing files are overwritten: if multiple cases use the same model and
strategy, only the last completed case remains.

The metrics JSON keeps the existing format, including the effective RBF and ray
marching settings, per-pixel distance/step count/hit, and `frameGpuTimeMs`.
The GPU time covers compute and drawing, excluding setup and file export.
Image and metrics come from the same frame. This is a single measurement, not
an average or FPS benchmark. Use the existing metric comparison scripts for
further analysis.

Saving requires the local development server and a browser with WebGPU and
`timestamp-query`. In interactive mode, **Capture Metrics** saves the same
three files and overwrites any batch or manual capture for that model and
strategy. Apply pending changes with **Apply RBF Config** or **Apply Lipschitz
Grid** before capturing.

## Build

Create a production bundle in `dist/`:

```bash
npm run build
```

## Deploy to GitHub Pages

1. Push this repo to GitHub.
2. In the repository settings, open `Pages`.
3. Set the source to `GitHub Actions`.
4. Push to `main`.
5. Wait for the `Deploy GitHub Pages` workflow to finish.
6. Open the URL shown in the deployment job.

The workflow uses the GitHub Pages base path automatically, so it works for project pages such as `https://username.github.io/rbf-raymarching/`.

## Vercel alternative

This project also works as a simple static Vercel deployment:

1. Import the repository into Vercel.
2. Set the build command to `npm run build`.
3. Set the output directory to `dist`.
4. Deploy.

Vercel is useful if you want preview links for branches and pull requests. GitHub Pages is simpler if you only need one stable URL from GitHub.
