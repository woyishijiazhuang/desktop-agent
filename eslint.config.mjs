import { defineConfig } from 'eslint/config'
import tseslint from '@electron-toolkit/eslint-config-ts'
// 仅关闭与格式化器（oxfmt）冲突的风格规则，不运行格式化检查
import eslintConfigPrettier from 'eslint-config-prettier'
import eslintPluginVue from 'eslint-plugin-vue'
import vueParser from 'vue-eslint-parser'

export default defineConfig(
  {
    // 根目录 index.js 是 electron-vite 主进程打包产物（未跟踪构建产物），不应被 lint；
    // .verify-dist 是浏览器验证用的临时构建目录（已在 .gitignore，eslint 不自动读它）。
    ignores: ['**/node_modules', '**/dist', '**/out', '**/.verify-dist', 'index.js']
  },
  tseslint.configs.recommended,
  eslintPluginVue.configs['flat/recommended'],
  {
    files: ['**/*.vue'],
    languageOptions: {
      parser: vueParser,
      parserOptions: {
        ecmaFeatures: {
          jsx: true
        },
        extraFileExtensions: ['.vue'],
        parser: tseslint.parser
      }
    }
  },
  {
    files: ['**/*.{ts,mts,tsx,vue}'],
    rules: {
      'vue/require-default-prop': 'off',
      'vue/multi-word-component-names': 'off',
      // 下划线前缀=有意保留的未使用参数/变量（如服务骨架方法里用于声明推送签名的参数）
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }
      ],
      'vue/block-lang': [
        'error',
        {
          script: {
            lang: 'ts'
          }
        }
      ]
    }
  },
  {
    // 分层守卫：渲染层只能从 @main 引入**类型**（编译期擦除），不能引入运行期值。
    // 引入值会把主进程模块及其依赖打进渲染包——一旦该模块用了 node / electron，
    // 构建仍然通过、运行时才炸。共享常量请放 @shared（见 src/shared/app-config.ts）。
    files: ['src/renderer/**/*.{ts,mts,tsx,vue}'],
    rules: {
      '@typescript-eslint/no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@main/*'],
              allowTypeImports: true,
              message:
                '渲染层禁止从主进程模块引入运行期值；共享常量/类型请放 @shared（见 src/shared/app-config.ts）'
            }
          ]
        }
      ]
    }
  },
  {
    // scripts/pack.mjs 是 Node 侧打包脚本（纯 JS），返回类型用 JSDoc 表达即可。
    // 只针对该文件：scripts 下其他脚本可能用行内 disable 处理同一规则，整体关闭会让那些注释失效。
    files: ['scripts/pack.mjs'],
    rules: {
      '@typescript-eslint/explicit-function-return-type': 'off'
    }
  },
  eslintConfigPrettier
)
