import { fileURLToPath, URL } from 'node:url';
import { copyFile, mkdir } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import path from 'node:path';
import vue from '@vitejs/plugin-vue';
import { defineConfig, type Plugin } from 'vite';

const projectRoot = fileURLToPath(new URL('.', import.meta.url));
const tesseractAssets = [
  {
    from: 'node_modules/tesseract.js/dist/worker.min.js',
    to: 'tesseract/worker.min.js'
  },
  {
    from: 'node_modules/tesseract.js-core/tesseract-core.wasm.js',
    to: 'tesseract/core/tesseract-core.wasm.js'
  },
  {
    from: 'node_modules/tesseract.js-core/tesseract-core-simd.wasm.js',
    to: 'tesseract/core/tesseract-core-simd.wasm.js'
  },
  {
    from: 'node_modules/tesseract.js-core/tesseract-core-lstm.wasm.js',
    to: 'tesseract/core/tesseract-core-lstm.wasm.js'
  },
  {
    from: 'node_modules/tesseract.js-core/tesseract-core-simd-lstm.wasm.js',
    to: 'tesseract/core/tesseract-core-simd-lstm.wasm.js'
  },
  {
    from: 'node_modules/@tesseract.js-data/deu/4.0.0_best_int/deu.traineddata.gz',
    to: 'tesseract/lang/deu.traineddata.gz'
  }
] as const;

function contentTypeFor(assetPath: string): string {
  if (assetPath.endsWith('.js')) {
    return 'application/javascript';
  }
  if (assetPath.endsWith('.gz')) {
    return 'application/gzip';
  }
  return 'application/octet-stream';
}

function copyTesseractAssets(): Plugin {
  return {
    name: 'copy-tesseract-assets',
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const url = new URL(request.url ?? '/', 'http://localhost');
        const asset = tesseractAssets.find((candidate) => url.pathname === `/${candidate.to}`);
        if (!asset) {
          next();
          return;
        }

        response.setHeader('Content-Type', contentTypeFor(asset.to));
        createReadStream(path.join(projectRoot, asset.from)).pipe(response);
      });
    },
    async writeBundle() {
      await Promise.all(
        tesseractAssets.map(async (asset) => {
          const target = path.join(projectRoot, 'dist/renderer', asset.to);
          await mkdir(path.dirname(target), { recursive: true });
          await copyFile(path.join(projectRoot, asset.from), target);
        })
      );
    }
  };
}

export default defineConfig({
  base: './',
  plugins: [vue(), copyTesseractAssets()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src/renderer', import.meta.url)),
      '@shared': fileURLToPath(new URL('./src/shared', import.meta.url)),
      '@workers': fileURLToPath(new URL('./src/workers', import.meta.url))
    }
  },
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: false
  },
  build: {
    outDir: 'dist/renderer',
    emptyOutDir: true
  }
});
