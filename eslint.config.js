// ESLint 的設定：檢查程式碼有沒有常見的錯誤，並用 Prettier 統一排版
// 執行方式：npx eslint .（加上 --fix 會自動修正排版）

import js from '@eslint/js'
import globals from 'globals'
import { defineConfig } from 'eslint/config'
import eslintPluginPrettierRecommended from 'eslint-plugin-prettier/recommended'

export default defineConfig([
  {
    files: ['**/*.{js,mjs,cjs}'],
    plugins: { js },
    extends: ['js/recommended'], // 使用 ESLint 建議的規則
    languageOptions: { globals: globals.node }, // 認得 Node.js 內建的變數，例如 process
  },
  eslintPluginPrettierRecommended, // 排版不符合 Prettier 時也算錯誤
])
