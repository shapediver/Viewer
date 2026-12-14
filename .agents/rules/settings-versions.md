# Viewer settings versions

Applies to `utils/settings/src/**`.

- Once a settings version has shipped in a viewer release, never change the values its conversion or default preset produce. Add a new version instead. Viewer 3.24 stays on 7.1 (package 1.3.3); 8.0 comes with 3.25.0 and holds the new rendering options and values (Michael, 14 Dec 2026). No viewer release uses 7.2 or 7.3 (the npm prerelease 1.4.0-rc.0 is not used). The new version's convertFromPrevious switches to the new values; its convertToPrevious keeps values and drops only keys the old version lacks. Reason: settings already stored with the old values would otherwise never be converted, and older viewers would get keys they cannot validate.
- `evaluateSettingsVersion` gets viewer versions as `3.3.<minor>.<patch>` and reads only the minor version: 3.24 → 7.1, 3.25 and later → 8.0 (package 1.4.0; the published 1.3.3 maps every viewer from 3.16 to 7.1). A patch release with its own settings version would have to read the 4th part too. The backend uses this function, so it needs the new package before it serves the new version.
