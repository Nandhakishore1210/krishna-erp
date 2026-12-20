module.exports = { preset: 'ts-jest', testEnvironment: 'node', setupFiles: process.env.DEBUG_API ? ['<rootDir>/test/debug-reporter.js'] : [], testTimeout: 120000, roots: ['<rootDir>/test'],
  globalSetup: '<rootDir>/test/global-setup.js', globalTeardown: '<rootDir>/test/global-teardown.js' };
