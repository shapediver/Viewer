/**
 * Collects the packages that have unit tests (`__tests__`). Each package keeps
 * its own `jest` field in package.json. Run `pnpm test:unit` from the root
 * after `pnpm build`: the tests import other workspace packages from `dist/`.
 */
module.exports = {
	projects: [
		"<rootDir>/features/attribute-visualization",
		"<rootDir>/features/interaction",
		"<rootDir>/features/transformation-tools",
		"<rootDir>/rendering-engine/intersection-engine",
		"<rootDir>/rendering-engine/intersection-restriction-engine",
		"<rootDir>/rendering-engine/rendering-engine-threejs",
		"<rootDir>/session-engine/session-engine",
		"<rootDir>/shared/node-tree",
		"<rootDir>/shared/services",
		"<rootDir>/shared/types",
		"<rootDir>/utils/settings",
	],
};
