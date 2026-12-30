import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: 5175,
    // Đóng gói app sẽ khóa các file này, theo dõi chúng làm máy chủ xem trước bị sập
    watch: { ignored: ['**/release/**', '**/backups/**'] },
  },
});
