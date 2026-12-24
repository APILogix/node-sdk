export {
  sourceMapResolver,
  SourceMapResolver,
  isPublicSourceMapAddress,
  createSourceMapLookup,
} from './processors/source-map-resolver.js'
export type {
  SourceMapResolverOptions,
  SourceMapNetworkDependencies,
} from './processors/source-map-resolver.js'
export {
  attachSourceContext,
  resetSourceContextCache,
  registerTrustedStackFile,
  isTrustedSourceContextFile,
} from './processors/source-context.js'
