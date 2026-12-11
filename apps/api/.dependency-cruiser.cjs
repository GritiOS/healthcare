/**
 * Module boundary rules (DEVELOPMENT_STANDARDS.md §3, spike S-03). Paths are relative to apps/api.
 */
module.exports = {
  forbidden: [
    {
      name: 'no-circular',
      severity: 'error',
      from: {},
      to: { circular: true },
    },
    {
      name: 'platform-must-not-import-modules',
      comment: 'Platform core (Layer 0) never depends on domain modules; use interfaces and events.',
      severity: 'error',
      from: { path: '(^|/)src/platform/' },
      to: { path: '(^|/)src/modules/' },
    },
    {
      name: 'modules-only-through-public-index',
      comment: 'A module may import another module only through its index.ts.',
      severity: 'error',
      from: { path: '(^|/)src/modules/([^/]+)/' },
      to: {
        path: '(^|/)src/modules/[^/]+/.+',
        pathNot: ['(^|/)src/modules/$2/', '(^|/)src/modules/[^/]+/index\\.ts$'],
      },
    },
    {
      name: 'modules-use-platform-public-index',
      comment: 'Domain modules use platform services through each service folder index.ts.',
      severity: 'error',
      from: { path: '(^|/)src/modules/' },
      to: { path: '(^|/)src/platform/[^/]+/.+', pathNot: '(^|/)src/platform/[^/]+/index\\.ts$' },
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    tsPreCompilationDeps: true,
    tsConfig: { fileName: 'tsconfig.json' },
    exclude: { path: '\\.test\\.ts$' },
  },
};
