const { resolve } = require('path');
var glob = require('glob');
var path = require('path');

const HtmlWebpackPlugin = require('html-webpack-plugin');
const { ESBuildMinifyPlugin } = require('esbuild-loader');
const { Compilation, ProvidePlugin, BannerPlugin } = require('webpack');
const MiniCssExtractPlugin = require('mini-css-extract-plugin');
const ReactRefreshWebpackPlugin = require('@pmmmwh/react-refresh-webpack-plugin');

const CopyPlugin = require('copy-webpack-plugin');

class EmitAppCssPlugin {
  apply(compiler) {
    compiler.hooks.thisCompilation.tap('EmitAppCssPlugin', (compilation) => {
      compilation.hooks.processAssets.tap(
        {
          name: 'EmitAppCssPlugin',
          stage: Compilation.PROCESS_ASSETS_STAGE_ADDITIONAL,
        },
        () => {
          const sourceAsset =
            compilation.getAsset('deepseek_tutor-sandbox.css') ||
            compilation.getAsset('index-sandbox.css') ||
            compilation.getAsset('deepseek_tutor.css');
          if (!sourceAsset) return;
          if (compilation.getAsset('App.css')) {
            compilation.updateAsset('App.css', sourceAsset.source);
          } else {
            compilation.emitAsset('App.css', sourceAsset.source);
          }
        }
      );
    });
  }
}

const isProd = process.env.NODE_ENV === 'production';
const isDevelopment = !isProd;

const fastRefresh = isDevelopment ? new ReactRefreshWebpackPlugin() : null;

const SANDBOX_SUFFIX = '-sandbox';

const config = {
  mode: isProd ? 'production' : 'development',
  entry: glob.sync('./src/widgets/**/*.tsx').reduce((obj, el) => {
    const rel = path
      .relative('src/widgets', el)
      .replace(/\.[tj]sx?$/, '')
      .replace(/\\/g, '/');

    obj[rel] = el;
    obj[`${rel}${SANDBOX_SUFFIX}`] = el;
    return obj;
  }, {}),

  output: {
    path: resolve(__dirname, 'dist'),
    filename: `[name].js`,
    publicPath: '',
  },
  resolve: {
    extensions: ['.js', '.jsx', '.ts', '.tsx'],
  },
  module: {
    rules: [
      {
        test: /\.(ts|tsx|jsx|js)?$/,
        loader: 'esbuild-loader',
        options: {
          loader: 'tsx',
          target: 'es2020',
          minify: false,
        },
      },
      {
        test: /\.css$/i,
        use: [
          MiniCssExtractPlugin.loader,
          { loader: 'css-loader', options: { url: false } },
          'postcss-loader',
        ],
      },
    ],
  },
  plugins: [
    new MiniCssExtractPlugin({
      filename: '[name].css',
    }),
    new HtmlWebpackPlugin({
      templateContent: `<!DOCTYPE html>
      <html>
      <head>
        <meta charset="utf-8" />
        <link rel="stylesheet" href="App.css" />
      </head>
      <body></body>
      <script type="text/javascript">
      const urlSearchParams = new URLSearchParams(window.location.search);
      const queryParams = Object.fromEntries(urlSearchParams.entries());
      const widgetName = queryParams["widgetName"];
      if (widgetName == undefined) {document.body.innerHTML+="Widget ID not specified."}

      const s = document.createElement('script');
      s.type = "module";
      s.src = widgetName+"${SANDBOX_SUFFIX}.js";
      document.body.appendChild(s);
      </script>
      </html>
    `,
      filename: 'index.html',
      inject: false,
    }),
    new ProvidePlugin({
      React: 'react',
      reactDOM: 'react-dom',
    }),
    new BannerPlugin({
      test: /\.js$/,
      banner: (file) => {
        return !file.chunk.name.includes(SANDBOX_SUFFIX) ? 'const IMPORT_META=import.meta;' : '';
      },
      raw: true,
    }),
    new CopyPlugin({
      patterns: [
        {
          from: 'public',
          to: '',
          globOptions: {
            ignore: ['**/App.css'],
          },
          transform(content, absoluteFrom) {
            if (process.env.REMNOTE_ONLINE !== '1' || path.basename(absoluteFrom) !== 'manifest.json') {
              return content;
            }
            const manifest = JSON.parse(content.toString());
            manifest.id = 'deepseek_explain_tutor_online';
            manifest.name = 'DeepSeek Explain & Tutor (Online)';
            return JSON.stringify(manifest, null, 2);
          },
        },
        { from: 'README.md', to: '' },
        { from: 'docs', to: 'docs' },
      ],
    }),
    new EmitAppCssPlugin(),
    fastRefresh,
  ].filter(Boolean),
};

if (isProd) {
  config.optimization = {
    minimize: isProd,
    minimizer: [new ESBuildMinifyPlugin()],
  };
} else {
  // for more information, see https://webpack.js.org/configuration/dev-server
  config.devServer = {
    port: 8080,
    open: false,
    hot: true,
    compress: true,
    allowedHosts: 'all',
    client: {
      webSocketURL: 'ws://localhost:8080/ws',
    },
    watchFiles: ['src/**/*', 'public/**/*'],
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': 'baggage, sentry-trace',
    },
  };
}

module.exports = config;
