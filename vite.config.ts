import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { build, defineConfig, type Plugin } from 'vite';

const rootDir = __dirname;
const distDir = resolve(rootDir, 'dist');

/**
 * Normalize HTML page output locations and build standalone MV3 bundles
 * for AudioWorklet (`capture-processor.js`) and Web Worker (`dsp-worker.js`)
 * with zero broken relative chunk imports.
 */
function pulsekeyMv3Plugin(): Plugin {
  return {
    name: 'pulsekey-mv3-plugin',
    apply: 'build',
    async closeBundle() {
      // 1. Copy manifest.json and _locales/ into dist/
      const manifestSrc = resolve(rootDir, 'manifest.json');
      if (existsSync(manifestSrc)) {
        copyFileSync(manifestSrc, resolve(distDir, 'manifest.json'));
      }
      const localesSrc = resolve(rootDir, '_locales');
      if (existsSync(localesSrc)) {
        cpSync(localesSrc, resolve(distDir, '_locales'), { recursive: true });
      }

      // 2. Flatten nested HTML files emitted by Vite so popup.html and offscreen.html live at dist/ root
      const flattenHtml = (nestedRelPath: string, targetFileName: string) => {
        const nestedPath = resolve(distDir, nestedRelPath);
        if (!existsSync(nestedPath)) return;
        let html = readFileSync(nestedPath, 'utf8');
        // Adjust relative paths that assumed two or three directories of nesting
        html = html.replace(/(href|src)="\.\.\/\.\.\/\.\.\//g, '$1="./');
        html = html.replace(/(href|src)="\.\.\/\.\.\//g, '$1="./');
        html = html.replace(/(href|src)="\.\.\//g, '$1="./');
        writeFileSync(resolve(distDir, targetFileName), html, 'utf8');
      };

      flattenHtml('src/ui/popup/index.html', 'popup.html');
      flattenHtml('src/offscreen/offscreen.html', 'offscreen.html');

      const nestedSrcDir = resolve(distDir, 'src');
      if (existsSync(nestedSrcDir)) {
        rmSync(nestedSrcDir, { recursive: true, force: true });
      }

      // 3. Build standalone AudioWorklet processor (IIFE, zero imports for audioWorklet.addModule)
      const workletEntry = resolve(rootDir, 'src/worklet/capture-processor.ts');
      if (existsSync(workletEntry)) {
        await build({
          configFile: false,
          logLevel: 'warn',
          build: {
            outDir: distDir,
            emptyOutDir: false,
            sourcemap: false,
            minify: 'esbuild',
            lib: {
              entry: workletEntry,
              name: 'PulsekeyCaptureProcessor',
              formats: ['iife'],
              fileName: () => 'capture-processor.js',
            },
            rollupOptions: {
              output: {
                inlineDynamicImports: true,
              },
            },
          },
        });
      }

      // 4. Build standalone module DSP Web Worker (single ES file, zero broken chunk imports)
      const workerEntry = resolve(rootDir, 'src/dsp/worker.ts');
      if (existsSync(workerEntry)) {
        await build({
          configFile: false,
          logLevel: 'warn',
          build: {
            outDir: distDir,
            emptyOutDir: false,
            sourcemap: false,
            minify: 'esbuild',
            lib: {
              entry: workerEntry,
              formats: ['es'],
              fileName: () => 'dsp-worker.js',
            },
            rollupOptions: {
              output: {
                inlineDynamicImports: true,
              },
            },
          },
        });
      }

      // 5. Build standalone floating overlay content script (IIFE, zero chunk imports)
      const overlayEntry = resolve(rootDir, 'src/content/floating-overlay.ts');
      if (existsSync(overlayEntry)) {
        await build({
          configFile: false,
          logLevel: 'warn',
          build: {
            outDir: distDir,
            emptyOutDir: false,
            sourcemap: false,
            minify: 'esbuild',
            lib: {
              entry: overlayEntry,
              name: 'PulsekeyFloatingOverlay',
              formats: ['iife'],
              fileName: () => 'floating-overlay.js',
            },
            rollupOptions: {
              output: {
                inlineDynamicImports: true,
              },
            },
          },
        });
      }

      // 6. Ensure icons directory exists in dist/ if generated in public/icons/
      const publicIcons = resolve(rootDir, 'public/icons');
      const distIcons = resolve(distDir, 'icons');
      if (existsSync(publicIcons) && !existsSync(distIcons)) {
        mkdirSync(distIcons, { recursive: true });
        cpSync(publicIcons, distIcons, { recursive: true });
      }
    },
  };
}

export default defineConfig({
  base: './',
  esbuild: {
    jsx: 'automatic',
    jsxImportSource: 'preact',
  },
  publicDir: resolve(rootDir, 'public'),
  plugins: [pulsekeyMv3Plugin()],
  build: {
    outDir: distDir,
    emptyOutDir: true,
    target: 'es2022',
    sourcemap: false,
    minify: 'esbuild',
    rollupOptions: {
      input: {
        popup: resolve(rootDir, 'src/ui/popup/index.html'),
        offscreen: resolve(rootDir, 'src/offscreen/offscreen.html'),
        background: resolve(rootDir, 'src/background/service-worker.ts'),
      },
      output: {
        entryFileNames: (chunkInfo) => {
          if (chunkInfo.name === 'background') return 'background.js';
          if (chunkInfo.name === 'offscreen') return 'offscreen.js';
          if (chunkInfo.name === 'popup') return 'popup.js';
          return 'assets/[name].js';
        },
        chunkFileNames: 'assets/[name]-[hash].js',
        assetFileNames: (assetInfo) => {
          const names = assetInfo.names ?? [];
          if (names.some((n) => n.endsWith('.css'))) {
            return 'assets/[name]-[hash][extname]';
          }
          return 'assets/[name]-[hash][extname]';
        },
      },
    },
  },
});
