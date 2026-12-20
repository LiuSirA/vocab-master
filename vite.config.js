import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { viteSingleFile } from 'vite-plugin-singlefile'

// 单文件构建：所有 JS/CSS/词库数据内联进一个 index.html
// 可直接双击打开（file:// 协议），也可放 NAS 任意目录
export default defineConfig({
  base: './',
  plugins: [react(), viteSingleFile()],
  build: {
    outDir: 'dist',
    // 保留 dist 下由定时同步写入的 news.json / science.json（不随每次构建清空）
    emptyOutDir: false,
    chunkSizeWarningLimit: 10000,
    assetsInlineLimit: 100000000,
    rollupOptions: {
      output: { inlineDynamicImports: true },
    },
  },
})
