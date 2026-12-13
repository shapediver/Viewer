# Viewer settings versions

Applies to `utils/settings/src/**`.

- Once a settings version has shipped in a viewer release, never change the values its conversion or default preset produce. Add a new version instead (7.3 for 3.24.1, Michael, 13 Dec 2026). The new version's convertFromPrevious switches to the new values; its convertToPrevious keeps values and drops only keys the old version lacks. Reason: settings already stored with the old values would otherwise never be converted, and older viewers would get keys they cannot validate.
- `evaluateSettingsVersion` gets viewer versions as `3.3.<minor>.<patch>` and reads only the minor version. A patch release with its own settings version must read the 4th part too. The backend uses this function, so it needs the new package before it serves the new version.
