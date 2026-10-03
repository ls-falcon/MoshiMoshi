module.exports = {
  moduleFileExtensions: ['js', 'json', 'ts'],
  rootDir: 'src',
  testRegex: '.*\\.spec\\.ts$',
  transform: {
    '^.+\\.(t|j)s$': 'ts-jest',
  },
  collectCoverageFrom: ['**/*.(t|j)s'],
  coverageDirectory: '../coverage',
  testEnvironment: 'node',
  // Freezes Date so tests cannot depend on the day they are run; see the file
  // for why the service layer's time windows make that a real hazard. It sits
  // beside jest.config.js rather than under rootDir, which is `src`.
  setupFiles: ['<rootDir>/../jest.setup.js'],
};
