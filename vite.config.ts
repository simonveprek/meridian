import { writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { join } from 'node:path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * Presentation mode's recorder. With VITE_PRESENTATION=record the app posts every answer the
 * backend gave it here, and the dev server writes them, gzipped, to public/presentation.json.gz, which
 * VITE_PRESENTATION=1 then replays (see src/presentation.ts). Dev server only.
 */
const presentationRecorder = (): Plugin => ({
  name: 'presentation-recorder',
  configureServer(server) {
    server.middlewares.use('/__presentation', (req, res) => {
      if (req.method !== 'POST') { res.statusCode = 405; res.end(); return; }
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const body = Buffer.concat(chunks);
        try {
          JSON.parse(body.toString('utf8'));
          writeFileSync(join(server.config.root, 'public/presentation.json.gz'), gzipSync(body, { level: 9 }));
          res.statusCode = 204;
        } catch {
          res.statusCode = 400;
        }
        res.end();
      });
    });
  },
});

export default defineConfig({
  // Hosted under a sub-path (GitHub Pages) when VITE_BASE says so.
  base: process.env.VITE_BASE ?? '/',
  plugins: [react(), presentationRecorder()],
  // The recorder writes into public/; that must not reload the page it is recording.
  server: { port: 5173, watch: { ignored: ['**/public/presentation.json.gz'] } },
});
