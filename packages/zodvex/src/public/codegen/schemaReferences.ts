import { readCodecBrand } from '../../internal/meta'
import { $ZodNullable, $ZodObject, $ZodOptional, $ZodType } from '../../internal/zod-core'
import { zx } from '../../internal/zx'
import { fingerprintCodec } from './codecFingerprint'
import type {
  DiscoveredFunction,
  DiscoveredModel,
  FunctionEmbeddedCodec,
  ModelEmbeddedCodec
} from './discover'
import { type CodecRef, type ZodToSourceContext, zodToSource } from './zodToSource'

type SchemaRef = {
  exportName: string
  /**
   * Property path relative to the model export, e.g. "schema.doc" for full
   * models or "schema" for union-slim. Emitted as `${exportName}.${schemaKey}`
   * unless `expression` is set.
   */
  schemaKey: string
  /**
   * Complete access expression to emit, e.g. "zx.doc(TaskModel)". Used for
   * slim models where there's no plain property path. When present, emitted
   * verbatim (the `zx` import is auto-added).
   */
  expression?: string
}

/** Emission helper: returns the full access expression for a SchemaRef. */
function refExpression(ref: SchemaRef): string {
  return ref.expression ?? `${ref.exportName}.${ref.schemaKey}`
}

export type CodecForGeneration = {
  exportName: string
  sourceFile: string
  schema: $ZodType
}

/**
 * Peels .optional() and .nullable() wrappers from a schema and checks
 * the identity map at each level. Returns the matched ref plus a
 * function that wraps an inner source string with the appropriate
 * optional/nullable syntax (chaining or functional for mini mode).
 */
function tryUnwrapToIdentity(
  schema: $ZodType,
  identityMap: Map<$ZodType, SchemaRef>,
  mini?: boolean
): { ref: SchemaRef; wrapSource: (inner: string) => string } | null {
  let current = schema
  const wrappers: Array<'optional' | 'nullable'> = []
  const maxDepth = 5

  for (let i = 0; i < maxDepth; i++) {
    if (current instanceof $ZodOptional) {
      wrappers.push('optional')
      current = current._zod.def.innerType
    } else if (current instanceof $ZodNullable) {
      wrappers.push('nullable')
      current = current._zod.def.innerType
    } else {
      break
    }

    const ref = identityMap.get(current)
    if (ref) {
      // Wrappers collected outermost-first, apply innermost-first
      const reversed = [...wrappers].reverse()
      return {
        ref,
        wrapSource: (inner: string) => {
          let result = inner
          for (const w of reversed) {
            result = mini ? `z.${w}(${result})` : `${result}.${w}()`
          }
          return result
        }
      }
    }
  }

  return null
}

/**
 * Checks if a ZodObject schema is structurally equivalent to
 * someModelSchema.partial() by comparing field-by-field identity.
 *
 * Zod's .partial() wraps each field in ZodOptional, preserving
 * the inner type identity. So we check: same keys, each field
 * is ZodOptional, and each inner type === the original model field.
 */
function tryMatchPartial(
  schema: $ZodType,
  identityMap: Map<$ZodType, SchemaRef>,
  mini?: boolean
): { ref: SchemaRef; wrapSource: (inner: string) => string } | null {
  if (!(schema instanceof $ZodObject)) return null
  const candidateShape = schema._zod.def.shape as Record<string, $ZodType>
  const candidateKeys = Object.keys(candidateShape).sort()

  for (const [modelSchema, ref] of identityMap) {
    if (!(modelSchema instanceof $ZodObject)) continue
    const modelShape = modelSchema._zod.def.shape as Record<string, $ZodType>
    const modelKeys = Object.keys(modelShape).sort()

    // Same key count and same keys
    if (candidateKeys.length !== modelKeys.length) continue
    if (candidateKeys.some((k, i) => k !== modelKeys[i])) continue

    // Every candidate field must be ZodOptional wrapping the model field by identity
    let allMatch = true
    for (const key of candidateKeys) {
      const candidateField = candidateShape[key]
      if (!(candidateField instanceof $ZodOptional)) {
        allMatch = false
        break
      }
      const inner = candidateField._zod.def.innerType
      if (inner !== modelShape[key]) {
        allMatch = false
        break
      }
    }

    if (allMatch) {
      return {
        ref,
        wrapSource: (inner: string) => (mini ? `z.partial(${inner})` : `${inner}.partial()`)
      }
    }
  }

  return null
}

/**
 * Derives a descriptive variable name for a model-embedded codec from
 * the model export name and the access path.
 *
 * Examples:
 *   ('UserModel', '.shape.email')                                      → '_userEmail'
 *   ('ActivityModel', '.shape.payload._zod.def.options[0].shape.email') → '_activityPayloadEmail'
 *   ('patients', '.shape.firstName')                                    → '_patientsFirstName'
 */
function deriveCodecVarName(modelExportName: string, accessPath: string): string {
  const base = modelExportName.replace(/Model$/, '')
  const prefix = base[0].toLowerCase() + base.slice(1)

  const fields = [...accessPath.matchAll(/\.shape\.(\w+)/g)].map(m => m[1])
  if (fields.length === 0) return `_${prefix}Codec`

  const fieldPart = fields.map((f, i) => (i === 0 ? f : f[0].toUpperCase() + f.slice(1))).join('')

  return `_${prefix}${fieldPart[0].toUpperCase() + fieldPart.slice(1)}`
}

type ResolutionInput = {
  functions: DiscoveredFunction[]
  models: DiscoveredModel[]
  codecs?: CodecForGeneration[]
  modelCodecs?: ModelEmbeddedCodec[]
  functionCodecs?: FunctionEmbeddedCodec[]
}

type ResolutionResult = {
  entries: { functionPath: string; args: string; returns: string }[]
  imports: string[]
  codecDeclarations: string[]
}

/** Owns schema reference choice and all imports/helpers required by that choice. */
export function resolveSchemaReferences(
  input: ResolutionInput,
  options?: { mini?: boolean }
): ResolutionResult {
  let { functions, models, codecs, modelCodecs, functionCodecs } = input
  // Sort every input collection by a stable key BEFORE walking. Discovery
  // order can vary across platforms (different filesystem traversal); we
  // need byte-identical output regardless of how the upstream walk ordered
  // things. See MR 206 in hotpot / zodvex codegen determinism investigation.
  const sortedModels = [...models].sort((a, b) =>
    `${a.sourceFile}|${a.exportName}`.localeCompare(`${b.sourceFile}|${b.exportName}`)
  )
  const sortedFunctions = [...functions].sort((a, b) =>
    a.functionPath.localeCompare(b.functionPath)
  )
  const sortedCodecs = codecs
    ? [...codecs].sort((a, b) =>
        `${a.sourceFile}|${a.exportName}`.localeCompare(`${b.sourceFile}|${b.exportName}`)
      )
    : undefined
  const sortedModelCodecs = modelCodecs
    ? [...modelCodecs].sort((a, b) =>
        `${a.modelSourceFile}|${a.modelExportName}|${a.schemaKey}|${a.accessPath}`.localeCompare(
          `${b.modelSourceFile}|${b.modelExportName}|${b.schemaKey}|${b.accessPath}`
        )
      )
    : undefined
  const sortedFunctionCodecs = functionCodecs
    ? [...functionCodecs].sort((a, b) =>
        `${a.functionSourceFile}|${a.functionExportName}|${a.schemaSource}|${a.accessPath}`.localeCompare(
          `${b.functionSourceFile}|${b.functionExportName}|${b.schemaSource}|${b.accessPath}`
        )
      )
    : undefined

  // Replace the parameter bindings with sorted views so the rest of the
  // function operates against deterministic order without further changes.
  models = sortedModels
  functions = sortedFunctions
  codecs = sortedCodecs
  modelCodecs = sortedModelCodecs
  functionCodecs = sortedFunctionCodecs

  // Build identity map: runtime schema object → model reference string
  const identityMap = new Map<$ZodType, SchemaRef>()
  const neededModelImports = new Set<string>()

  for (const model of models) {
    if (model.schemas) {
      // Full model: existing behavior — schema.doc, schema.insert, etc.
      for (const key of ['doc', 'insert', 'update', 'docArray', 'paginatedDoc'] as const) {
        identityMap.set(model.schemas[key] as $ZodType, {
          exportName: model.exportName,
          schemaKey: `schema.${key}`
        })
      }
    } else if (model._modelRef) {
      // Slim model: schemas live in the per-model zx WeakMap cache, not on the
      // model object. Populate identityMap with cached `zx.*` instances so
      // function code like `returns: zx.doc(SlimModel)` resolves by identity.
      // Emit `zx.doc(SlimModel)` (not `SlimModel.doc`) since slim models have
      // no such property.
      const ref = model._modelRef as any
      const slimKeys = [
        { key: 'doc', schema: zx.doc(ref) as $ZodType, expr: `zx.doc(${model.exportName})` },
        { key: 'insert', schema: zx.base(ref) as $ZodType, expr: `zx.base(${model.exportName})` },
        { key: 'base', schema: zx.base(ref) as $ZodType, expr: `zx.base(${model.exportName})` },
        {
          key: 'update',
          schema: zx.update(ref) as $ZodType,
          expr: `zx.update(${model.exportName})`
        },
        {
          key: 'docArray',
          schema: zx.docArray(ref) as $ZodType,
          expr: `zx.docArray(${model.exportName})`
        }
      ]
      for (const { key, schema, expr } of slimKeys) {
        identityMap.set(schema, {
          exportName: model.exportName,
          schemaKey: key,
          expression: expr
        })
      }
      // Union slim retains `.schema` on the model object — map that too so
      // `returns: SlimModel.schema` resolves as a direct property reference.
      if (ref.schema instanceof $ZodType) {
        identityMap.set(ref.schema, {
          exportName: model.exportName,
          schemaKey: 'schema'
        })
      }
    }
  }

  // Build codec identity map for zodToSource
  const codecMap = new Map<$ZodType, CodecRef>()
  if (codecs) {
    for (const codec of codecs) {
      const importPath = `../${codec.sourceFile.replace(/\.ts$/, '.js')}`
      codecMap.set(codec.schema, {
        exportName: codec.exportName,
        sourceFile: importPath
      })
    }
  }

  // Add model-embedded codecs to the codecMap (exported codecs take precedence)
  const modelCodecVars: { varName: string; expression: string; modelExportName: string }[] = []
  const MODEL_CODEC_SENTINEL = '__model_codec__'
  // Build slim model lookup for codec expression generation
  const slimModelNames = new Set(
    models.filter(m => !m.schemas && m._modelRef).map(m => m.exportName)
  )
  if (modelCodecs) {
    for (const mc of modelCodecs) {
      // Skip if this codec is already in codecMap (exported codec takes precedence)
      if (codecMap.has(mc.codec)) continue

      const varName = deriveCodecVarName(mc.modelExportName, mc.accessPath)
      // Slim models: schemas are cached in the zx WeakMap, accessed via
      //   zx.doc(Model) / zx.base(Model) / zx.update(Model).
      // Full models: schema bundle is at Model.schema.{doc,insert,update,...}.
      const isSlim = slimModelNames.has(mc.modelExportName)
      let schemaAccess: string
      if (isSlim) {
        // Map walkModelCodecs keys (doc/insert/update) to their zx equivalents.
        const slimKey = mc.schemaKey === 'insert' ? 'base' : mc.schemaKey
        schemaAccess = `zx.${slimKey}(${mc.modelExportName})`
      } else {
        schemaAccess = `${mc.modelExportName}.schema.${mc.schemaKey}`
      }
      const expression = `extractCodec(${schemaAccess}${mc.accessPath})`
      modelCodecVars.push({ varName, expression, modelExportName: mc.modelExportName })
      codecMap.set(mc.codec, {
        exportName: varName,
        sourceFile: MODEL_CODEC_SENTINEL
      })
    }
  }

  // Resolve function-embedded codecs against existing codecs by structural fingerprint.
  // Factory-created codecs (like tagged(), encrypted()) produce new instances each call,
  // so identity matching fails. Fingerprinting matches by wire+runtime+transform,
  // allowing us to reference the model/standalone codec instead of importing the function.
  // This avoids circular imports: functions.ts → _zodvex/api.ts → functionFile.ts → functions.ts
  //
  // Ambiguity handling: when multiple codecs share a fingerprint they are, by the
  // fingerprint contract, behaviorally interchangeable — so any one is a correct
  // reference. We prefer a same-source-file candidate, otherwise we pick the
  // stable-sorted-first so output is byte-identical across discovery orders
  // (hotpot MR 206). We MUST NOT fall through to inline serialization: a codec
  // inlined via zodToSource loses its transform (emits the wire schema only),
  // which silently breaks the client encode/decode path with no build signal.
  //
  // Zero candidates means the codec exists only inside the function (no model
  // twin, not exported standalone) and has no importable reference. We collect
  // every such case and hard-error after the loop — a loud build-time failure
  // beats silent boundary corruption.
  if (functionCodecs) {
    type Candidate = { ref: CodecRef; sourceFile: string | undefined; brand: string | undefined }
    const fingerprintMap = new Map<string, Candidate[]>()
    // brand → importable candidates that declared it. Brand is the author's
    // explicit identity (see docs/adr/0005-codec-provenance-brands.md),
    // matched ahead of the structural fingerprint and namespaced across factories.
    const brandMap = new Map<string, Candidate[]>()

    // Build a lookup from codec schema → source file when we know it. Standalone
    // exported codecs carry a sourceFile in their CodecRef; model-embedded codecs
    // do not (their sourceFile is the MODEL_CODEC_SENTINEL).
    const codecSchemaToSourceFile = new Map<$ZodType, string>()
    for (const c of codecs ?? []) {
      codecSchemaToSourceFile.set(c.schema, c.sourceFile)
    }
    for (const mc of modelCodecs ?? []) {
      codecSchemaToSourceFile.set(mc.codec, mc.modelSourceFile)
    }

    for (const [codecSchema, ref] of codecMap) {
      const sourceFile = codecSchemaToSourceFile.get(codecSchema)
      const brand = readCodecBrand(codecSchema)
      const candidate: Candidate = { ref, sourceFile, brand }
      const fp = fingerprintCodec(codecSchema)
      if (fp) {
        const existing = fingerprintMap.get(fp)
        if (existing) existing.push(candidate)
        else fingerprintMap.set(fp, [candidate])
      }
      if (brand) {
        const existing = brandMap.get(brand)
        if (existing) existing.push(candidate)
        else brandMap.set(brand, [candidate])
      }
    }

    const undiscoverable: { fn: string; path: string }[] = []

    for (const fc of functionCodecs) {
      if (codecMap.has(fc.codec)) continue

      // 1. Brand match — declared identity. Collision-free and namespaced: a
      //    branded codec resolves only against codecs that declared the same brand.
      const brand = readCodecBrand(fc.codec)
      let candidates: Candidate[] | undefined = brand ? brandMap.get(brand) : undefined

      // 2. Fingerprint fallback — structural identity. Exclude any candidate that
      //    declared a *different* brand (a cross-factory match would violate the
      //    brand's intent); unbranded candidates are always eligible.
      if (!candidates || candidates.length === 0) {
        const fp = fingerprintCodec(fc.codec)
        candidates = (fp ? fingerprintMap.get(fp) : undefined)?.filter(
          c => c.brand === undefined || c.brand === brand
        )
      }

      if (!candidates || candidates.length === 0) {
        undiscoverable.push({ fn: fc.functionExportName, path: fc.accessPath })
        continue
      }

      let chosen: CodecRef
      if (candidates.length === 1) {
        chosen = candidates[0].ref
      } else {
        // Prefer a unique same-source-file candidate; otherwise pick the
        // stable-sorted-first. Either way we reference a real codec — never
        // inline a transform-less husk.
        const sameFile = candidates.filter(c => c.sourceFile === fc.functionSourceFile)
        if (sameFile.length === 1) {
          chosen = sameFile[0].ref
        } else {
          const sorted = [...candidates].sort((a, b) =>
            `${a.sourceFile ?? ''}|${a.ref.exportName}`.localeCompare(
              `${b.sourceFile ?? ''}|${b.ref.exportName}`
            )
          )
          chosen = sorted[0].ref
          // Branded cohorts are interchangeable by the author's explicit
          // declaration — only flag ambiguity for inferred (unbranded) matches.
          if (!brand) {
            console.warn(
              `[zodvex] Note: Codec in ${fc.functionExportName}() (${fc.accessPath}) matches ${candidates.length} fingerprint-equivalent codecs ` +
                `(${candidates.map(c => c.ref.exportName).join(', ')}). Referencing '${chosen.exportName}'. ` +
                `Export the codec standalone or give it a brand if you want the reference to be explicit.`
            )
          }
        }
      }

      codecMap.set(fc.codec, chosen)
    }

    if (undiscoverable.length > 0) {
      const list = undiscoverable.map(u => `  - ${u.fn}() at ${u.path}`).join('\n')
      throw new Error(
        `[zodvex] ${undiscoverable.length} codec(s) in function args/returns have no importable reference ` +
          `(not exported standalone, not embedded in a model, or refined with .refine()/.superRefine()/.check(), ` +
          `which codegen cannot match by structure). The generated client cannot encode or decode ` +
          `them, which silently breaks the codec boundary. Export each codec standalone (or add it to a model) ` +
          `so codegen can import it:\n${list}`
      )
    }
  }

  const zodToSourceCtx: ZodToSourceContext = {
    codecMap,
    neededCodecImports: new Map(),
    undiscoverableCodecs: [],
    mini: options?.mini
  }

  // Track which imports we need
  let needsZod = false
  let needsZx = false

  function emitRef(ref: SchemaRef): string {
    neededModelImports.add(ref.exportName)
    const expr = refExpression(ref)
    // Slim-model refs use zx.* helpers; ensure `zx` is imported in the output.
    if (ref.expression?.startsWith('zx.')) needsZx = true
    return expr
  }

  // Resolve each schema to either a model reference or serialized source
  function resolveSchema(schema: $ZodType | unknown): string {
    if (!schema) return 'undefined'
    const s = schema as $ZodType

    // 1. Direct identity match
    const ref = identityMap.get(s)
    if (ref) return emitRef(ref)

    // 2. Wrapper-aware identity match (peel .nullable()/.optional())
    const unwrapped = tryUnwrapToIdentity(s, identityMap, options?.mini)
    if (unwrapped) return unwrapped.wrapSource(emitRef(unwrapped.ref))

    // 3. Partial-aware match (detect .partial() of a model schema)
    const partialMatch = tryMatchPartial(s, identityMap, options?.mini)
    if (partialMatch) return partialMatch.wrapSource(emitRef(partialMatch.ref))

    // 4. Fall back to zodToSource (with codec context)
    const source = zodToSource(s, zodToSourceCtx)
    if (source.includes('z.')) needsZod = true
    if (source.includes('zx.')) needsZx = true
    return source
  }

  const entries = functions.map(fn => ({
    functionPath: fn.functionPath,
    args: resolveSchema(fn.zodArgs),
    returns: resolveSchema(fn.zodReturns)
  }))

  // Determine which model codec vars were actually used (referenced by zodToSource)
  const usedModelCodecVars = modelCodecVars.filter(mc => {
    const sentinelExports = zodToSourceCtx.neededCodecImports.get(MODEL_CODEC_SENTINEL)
    return sentinelExports?.has(mc.varName)
  })

  // Add model imports for models referenced by used model codec vars.
  // Slim codec vars use zx.base(Model)/zx.doc(Model) expressions — require zx import.
  if (usedModelCodecVars.length > 0) {
    for (const mc of usedModelCodecVars) {
      neededModelImports.add(mc.modelExportName)
      if (mc.expression.includes('zx.')) needsZx = true
    }
  }

  // Build imports
  const imports: string[] = []
  const zodImport = options?.mini ? 'zod/mini' : 'zod'
  if (needsZod) imports.push(`import { z } from '${zodImport}'`)

  // Build single client-safe zodvex import (root full path or zodvex/mini)
  const zodvexImport = options?.mini ? 'zodvex/mini' : 'zodvex'
  const coreImports: string[] = []
  if (needsZx) coreImports.push('zx')
  if (usedModelCodecVars.length > 0) coreImports.push('extractCodec')
  if (coreImports.length > 0) {
    imports.push(`import { ${coreImports.join(', ')} } from '${zodvexImport}'`)
  }

  for (const exportName of [...neededModelImports].sort()) {
    const model = models.find(m => m.exportName === exportName)
    if (model) {
      const importPath = `../${model.sourceFile.replace(/\.ts$/, '.js')}`
      imports.push(`import { ${exportName} } from '${importPath}'`)
    }
  }

  // Codec imports (collected by zodToSource via context). Sort the map's
  // outer keys (import paths) and the inner Set values (export names) so
  // the final import section is byte-stable across discovery orders.
  const sortedCodecImportPaths = [...zodToSourceCtx.neededCodecImports.keys()].sort()
  for (const importPath of sortedCodecImportPaths) {
    if (importPath === MODEL_CODEC_SENTINEL) continue
    const exportNames = zodToSourceCtx.neededCodecImports.get(importPath) ?? new Set<string>()
    const names = Array.from(exportNames).sort().join(', ')
    imports.push(`import { ${names} } from '${importPath}'`)
  }

  return {
    entries,
    imports,
    codecDeclarations: usedModelCodecVars.map(mc => `const ${mc.varName} = ${mc.expression}`)
  }
}
