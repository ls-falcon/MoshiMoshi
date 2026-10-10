const path = require('path');

/**
 * Bundles the API into a single `dist/main.js` for production (EC2 / Docker).
 *
 * Why bundle at all: `@moshimoshi/shared` ships TypeScript source and points
 * `main` at `src/index.ts` (AGENTS.md 12), which Metro and `tsc` read happily but
 * `node` cannot execute. A plain `tsc` build leaves a bare
 * `require("@moshimoshi/shared")` in the output that fails at runtime with
 * ERR_MODULE_NOT_FOUND. Compiling shared instead would violate the rule that it
 * stays uncompiled, so the API build inlines it and ships one self-contained file.
 *
 * `ts-loader` (not swc/babel) is deliberate: NestJS DI depends on the
 * `design:paramtypes` metadata that only `emitDecoratorMetadata` produces, and
 * ts-loader runs the real tsconfig. Swapping it would silently break
 * constructor injection.
 *
 * Native and generated modules stay external. They must load from real
 * node_modules at runtime: Prisma resolves an engine binary via relative paths,
 * and argon2 is a compiled addon.
 */
module.exports = {
  externals: [
    ({ request }, callback) => {
      if (!request) return callback();

      const external = [
        '@prisma/client',
        'argon2',
        'bcrypt',
        '.prisma',
        // `@nestjs/core` transitively pulls in `@nestjs/websockets`, whose
        // `SocketModule.initializeAdapter` statically requires the Socket.IO
        // adapter as its default. That branch only runs when a provider carries
        // `@WebSocketGateway` metadata, and this app registers no gateway (the
        // media transport owns its own `ws` server), so the package is never
        // loaded at runtime. Webpack still resolves the literal `require`, so it
        // must exist or be external; marking it external keeps it out of the
        // bundle while leaving the never-taken fallback path intact.
        '@nestjs/platform-socket.io',
      ].some((mod) => request === mod || request.startsWith(`${mod}/`));

      if (external) return callback(null, `commonjs ${request}`);
      return callback();
    },
  ],
  resolve: {
    extensions: ['.ts', '.js', '.json'],
    // Without this, webpack resolves @moshimoshi/shared through the pnpm
    // junction and then refuses to parse the .ts file it lands on.
    alias: {
      '@moshimoshi/shared': path.resolve(__dirname, '../../packages/shared/src/index.ts'),
    },
  },
  module: {
    rules: [
      {
        test: /\.[cm]?tsx?$/,
        exclude: /node_modules/,
        use: {
          loader: 'ts-loader',
          options: {
            configFile: path.resolve(__dirname, 'tsconfig.build.json'),
            transpileOnly: true, // types are already checked by `pnpm typecheck`
            compilerOptions: { module: 'commonjs', declaration: false },
          },
        },
      },
    ],
  },
};
