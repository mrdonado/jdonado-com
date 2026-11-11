// Request selection for the Amplify Hosting compute resource. Kept free of Node APIs and
// dependencies so it can be unit tested and copied verbatim into the deploy bundle.
const SITE = 'https://www.jdonado.com'

export const MARKDOWN_404 =
	'# 404 — Page not found\n\n' +
	'The page you requested does not exist on jdonado.com. ' +
	`Start from the [homepage](${SITE}/), the [agent guide](${SITE}/llms.txt) ` +
	`or the [sitemap](${SITE}/sitemap-index.xml).\n`

const HTML = 'text/html; charset=utf-8'
const MARKDOWN = 'text/markdown; charset=utf-8'
const PAGE_CACHE = 'public, max-age=0, must-revalidate'

// Generic */* and absent Accept stay HTML. Respect explicitly disabled media types.
export function prefersMarkdown(accept = '') {
	let markdown = 0
	let html = 0
	for (const entry of String(accept).split(',')) {
		const [type, ...parameters] = entry.toLowerCase().trim().split(';')
		let q = 1
		for (const parameter of parameters) {
			const match = /^\s*q\s*=\s*(0(?:\.\d+)?|1(?:\.0+)?)\s*$/.exec(parameter)
			if (match) q = Number(match[1])
		}
		if (type.trim() === 'text/markdown') markdown = Math.max(markdown, q)
		if (type.trim() === 'text/html') html = Math.max(html, q)
	}
	return markdown > 0 && markdown > html
}

// Returns a relative file path inside the site bundle, or null for unsafe input.
function toRelativePath(pathname) {
	let decoded
	try {
		decoded = decodeURIComponent(pathname)
	} catch {
		return null
	}
	if (decoded.includes('\0') || decoded.includes('\\')) return null
	const segments = decoded.split('/').slice(1)
	if (segments.some((segment) => segment === '..' || segment === '.')) return null
	return segments.join('/')
}

/**
 * @param {{ method: string, url: string, accept?: string }} request
 * @param {{ headers: Record<string, string>, read: (path: string) => Uint8Array | string | null }} site
 */
export function resolveRequest({ method, url, accept }, site) {
	const respond = (status, headers, body = '') => ({
		status,
		headers: { ...site.headers, ...headers },
		body
	})
	if (method !== 'GET' && method !== 'HEAD') {
		return respond(
			405,
			{
				Allow: 'GET, HEAD',
				'Content-Type': 'text/plain; charset=utf-8',
				'Cache-Control': 'no-store'
			},
			'Method Not Allowed\n'
		)
	}

	const { pathname, search } = new URL(url, 'http://localhost')
	const markdown = prefersMarkdown(accept)

	if (pathname === '/') {
		const body = site.read(markdown ? 'index.md' : 'index.html')
		if (body !== null) {
			// The shared CDN cache key does not include Accept, so only browsers may cache.
			return respond(
				200,
				{
					'Content-Type': markdown ? MARKDOWN : HTML,
					Vary: 'Accept',
					'Cache-Control': 'private, no-cache'
				},
				body
			)
		}
	}

	// Fallback for paths the static primitive did not serve (for example directory indexes).
	const file = pathname === '/' ? null : toRelativePath(pathname)
	if (file !== null) {
		let page = null
		if (pathname.endsWith('/')) {
			page = site.read(`${file}index.html`)
		} else if (site.read(`${file}/index.html`) !== null) {
			return respond(301, { Location: `${pathname}/${search}`, 'Cache-Control': 'no-store' })
		} else if (file.endsWith('.html')) {
			page = site.read(file)
		}
		if (page !== null) {
			return respond(200, { 'Content-Type': HTML, 'Cache-Control': PAGE_CACHE }, page)
		}
	}

	const htmlNotFound = markdown ? null : site.read('404.html')
	return respond(
		404,
		{
			'Content-Type': htmlNotFound === null ? MARKDOWN : HTML,
			Vary: 'Accept',
			'Cache-Control': 'no-store'
		},
		htmlNotFound ?? MARKDOWN_404
	)
}
