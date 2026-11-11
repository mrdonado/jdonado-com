// Builds the Amplify Hosting deployment bundle (.amplify-hosting) from the committed dist/.
// Runs during the Amplify build phase without installed dependencies, so use only Node APIs.
import {
	cpSync,
	existsSync,
	mkdirSync,
	readFileSync,
	readdirSync,
	rmSync,
	writeFileSync
} from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repository = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

const unquote = (value) => {
	const text = value.trim()
	if (text.length >= 2 && text[0] === "'" && text.at(-1) === "'") {
		return text.slice(1, -1).replaceAll("''", "'")
	}
	if (text.length >= 2 && text[0] === '"' && text.at(-1) === '"') return text.slice(1, -1)
	return text
}

// Reads the `'**'` headers from customHttp.yml so compute responses keep the same security
// headers as static files. Supports the plain/quoted, folded scalars that file uses.
export function parseGlobalHeaders(yaml) {
	const headers = {}
	let inGlobal = false
	let key = null
	let value = null
	let valueIndent = 0
	const flush = () => {
		if (key !== null && value !== null) headers[key] = unquote(value.join(' '))
		key = null
		value = null
	}
	for (const line of yaml.split(/\r?\n/)) {
		const trimmed = line.trim()
		const pattern = /^-\s*pattern:\s*(.+)$/.exec(trimmed)
		if (pattern) {
			flush()
			inGlobal = unquote(pattern[1]) === '**'
			continue
		}
		if (!inGlobal || trimmed === '' || trimmed.startsWith('#')) continue
		const keyMatch = /^-\s*key:\s*(.+)$/.exec(trimmed)
		const valueMatch = /^(\s*)value:\s*(.*)$/.exec(line)
		if (keyMatch) {
			flush()
			key = unquote(keyMatch[1])
		} else if (valueMatch) {
			value = [valueMatch[2]]
			valueIndent = valueMatch[1].length
		} else if (value !== null && line.search(/\S/) > valueIndent) {
			value.push(trimmed)
		}
	}
	flush()
	// Compute responses choose their own caching per representation.
	delete headers['Cache-Control']
	return headers
}

function htmlFiles(directory, base = directory) {
	return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
		const full = path.join(directory, entry.name)
		if (entry.isDirectory()) return htmlFiles(full, base)
		return entry.name.endsWith('.html') ? [path.relative(base, full)] : []
	})
}

export function buildAmplifyHosting({
	dist = path.join(repository, 'dist'),
	out = path.join(repository, '.amplify-hosting'),
	customHttp = path.join(repository, 'customHttp.yml'),
	computeSource = path.join(repository, 'infrastructure', 'amplify-compute'),
	packageJson = path.join(repository, 'package.json')
} = {}) {
	for (const required of ['index.html', 'index.md', '404.html']) {
		if (!existsSync(path.join(dist, required))) {
			throw new Error(`${path.join(dist, required)} is missing; run pnpm build first`)
		}
	}
	rmSync(out, { recursive: true, force: true })
	cpSync(dist, path.join(out, 'static'), { recursive: true })

	const compute = path.join(out, 'compute', 'default')
	mkdirSync(path.join(compute, 'site'), { recursive: true })
	for (const file of ['handler.mjs', 'server.mjs']) {
		cpSync(path.join(computeSource, file), path.join(compute, file))
	}
	// The compute resource is self-contained: it only needs HTML pages and the Markdown homepage.
	for (const file of [...htmlFiles(dist), 'index.md']) {
		mkdirSync(path.dirname(path.join(compute, 'site', file)), { recursive: true })
		cpSync(path.join(dist, file), path.join(compute, 'site', file))
	}
	writeFileSync(path.join(compute, 'package.json'), '{ "type": "module" }\n')
	writeFileSync(
		path.join(compute, 'headers.json'),
		JSON.stringify(parseGlobalHeaders(readFileSync(customHttp, 'utf8')), null, '\t') + '\n'
	)

	const { dependencies } = JSON.parse(readFileSync(packageJson, 'utf8'))
	const manifest = {
		version: 1,
		routes: [
			// Only the homepage is negotiated; it cannot be a static file because CDN routing
			// cannot branch on Accept.
			{ path: '/', target: { kind: 'Compute', src: 'default' } },
			{
				path: '/*',
				target: { kind: 'Static' },
				// Static misses (404s) get an Accept-aware error body from compute.
				fallback: { kind: 'Compute', src: 'default' }
			}
		],
		computeResources: [{ name: 'default', runtime: 'nodejs22.x', entrypoint: 'server.mjs' }],
		framework: { name: 'astro', version: dependencies.astro.replace(/^[^\d]*/, '') }
	}
	writeFileSync(path.join(out, 'deploy-manifest.json'), JSON.stringify(manifest, null, '\t') + '\n')
	return manifest
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
	buildAmplifyHosting()
	console.log('Amplify Hosting bundle written to .amplify-hosting')
}
