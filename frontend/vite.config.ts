import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// The frontend talks to the backend via VITE_BACKEND_URL (see .env). We also
// set host:true so the booth can be opened from a phone/tablet on the LAN.
export default defineConfig({
  plugins: [react()],
  server: {
    host: true,
    port: 5173,
  },
  // Production: `vite preview` serves the built static site. Same port/host as
  // dev so the booth (and LAN phones/tablets) use one consistent URL.
  preview: {
    host: true,
    port: 5173,
  },
});
