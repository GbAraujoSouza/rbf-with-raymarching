const path = require("path");
const HtmlWebpackPlugin = require("html-webpack-plugin");

const fs = require("fs");

module.exports = (env = {}, argv = {}) => {
  const mode = argv.mode ?? "development";
  const isProduction = mode === "production";
  const publicPath = env.publicPath ?? "/";

  return {
    mode,
    entry: "./src/main.ts",
    devtool: isProduction ? "source-map" : "eval-cheap-module-source-map",
    output: {
      clean: true,
      filename: isProduction ? "assets/[name].[contenthash].js" : "assets/[name].js",
      path: path.resolve(__dirname, "dist"),
      publicPath
    },
    resolve: {
      extensions: [".ts", ".js"]
    },
    module: {
      rules: [
        {
          test: /\.ts$/,
          exclude: /node_modules/,
          use: "ts-loader"
        },
        {
          test: /\.css$/i,
          use: ["style-loader", "css-loader"]
        },
        {
          test: /\.wgsl$/,
          type: "asset/source"
        },
        {
          test: /\.obj$/,
          type: "asset/source"
        },
        {
          test: /\.ply$/,
          type: "asset/source"
        },
        {
          test: /\.xyzn$/,
          type: "asset/source"
        }
      ]
    },
    plugins: [
      new HtmlWebpackPlugin({
        template: "./src/index.html"
      })
    ],
    devServer: {
      setupMiddlewares: (middlewares, devServer) => {
        devServer.app.post("/write-experiment", (req, res) => {
            let contents = "";
            req.setEncoding("utf8");
            req.on("data", chunk => contents += chunk);
            req.on("end", () => {
                try {
                    const { snapshot, image, plotImage } = JSON.parse(contents);
                    const strategy = ["naive", "gradient", "cellLocalLipschitz", "stepTracing"][snapshot.rayMarchingConfig.strategy];
                    const pngPrefix = "data:image/png;base64,";
                    const scene = snapshot.sceneId.replace(/[^a-zA-Z0-9_-]/g, "_");
                    const directory = path.join(__dirname, "results", scene);
                    fs.mkdirSync(directory, { recursive: true });

                    const { correctionLinear, correctionPower } = snapshot.rayMarchingConfig;
                    const [a, b] = [correctionLinear, correctionPower].map((value) => {
                        const coefficient = Number(value);
                        return Number.isInteger(coefficient) ? coefficient.toFixed(1) : String(coefficient);
                    });
                    const outputPath = path.join(
                        directory,
                        `${strategy}_a${a}_b${b}`,
                    );
                    fs.writeFileSync(`${outputPath}.png`, Buffer.from(image.slice(pngPrefix.length), "base64"));
                    fs.writeFileSync(`${outputPath}-plot.png`, Buffer.from(plotImage.slice(pngPrefix.length), "base64"));
                    fs.writeFileSync(`${outputPath}.json`, JSON.stringify(snapshot));

                    console.log(`Experiment saved to ${outputPath}`);
                    res.status(201).end();
                } catch (error) {
                    console.error("Experiment export failed:", error);
                    res.status(500).send("Could not write experiment files.");
                }
            });
        });
        return middlewares;
      },
      static: {
        directory: path.resolve(__dirname, "dist")
      },
      host: "0.0.0.0",
      port: 8000,
      open: false,
      hot: true
    }
  };
};
