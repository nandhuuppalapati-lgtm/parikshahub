import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// In development, /api goes to the gateway; in Docker the gateway serves the built files itself.
export default defineConfig({
  plugins: [react()],
  server: { proxy: { '/api': 'http://localhost:8080' } },
});
