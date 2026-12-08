# MARCO-POLIT — Intellectual Property, Licensing & Software Bill of Materials (SBOM)

**Inspection Date:** 2026-12-07  
**Application Version:** `0.1.0-alpha.1` (`package.json`)  
**Audit Method:** Direct inspection of `/package.json`, installed `/node_modules/*/package.json`, and `bun audit`.

---

## 1. Software Bill of Materials (Verified Installed Packages — Part 13)

### Production Dependencies (`12` packages)
| Package | Declared Range | Installed Version | License | Purpose |
| :--- | :--- | :--- | :--- | :--- |
| `@google/genai` | `^2.4.0` | `2.32.0` | `Apache-2.0` | Official Google Gemini SDK |
| `@modelcontextprotocol/sdk` | `^1.32.2` | `1.32.2` | `MIT` | MCP Server (`StreamableHTTP`) & Remote Client Bridge |
| `@tailwindcss/vite` | `^4.3.3` | `4.3.5` | `MIT` | Tailwind CSS v4 Vite integration |
| `@vitejs/plugin-react` | `^6.1.1` | `6.3.1` | `MIT` | React JSX transform & Vite build plugin |
| `dotenv` | `^17.2.3` | `17.4.2` | `BSD-2-Clause` | Local `.env` loading |
| `express` | `^4.21.2` | `4.22.3` | `MIT` | HTTP API server & middleware |
| `lucide-react` | `^0.546.0` | `0.546.0` | `ISC` | UI icon set (open-source ISC license) |
| `motion` | `^12.23.24` | `12.43.0` | `MIT` | UI motion primitives |
| `react` | `^19.0.1` | `19.3.1` | `MIT` | Frontend UI runtime |
| `react-dom` | `^19.0.1` | `19.3.1` | `MIT` | React DOM renderer |
| `vite` | `^8.3.0` | `8.4.1` | `MIT` | Frontend bundler |
| `zod` | `^4.6.7` | `4.6.7` | `MIT` | Schema validation for tool inputs & MCP |

### Development Dependencies (`9` packages)
| Package | Declared Range | Installed Version | License |
| :--- | :--- | :--- | :--- |
| `@types/express` | `^4.17.21` | `4.17.25` | `MIT` |
| `@types/node` | `^22.14.0` | `22.20.7` | `MIT` |
| `@types/react` | `^19.3.0` | `19.3.3` | `MIT` |
| `@types/react-dom` | `^19.3.0` | `19.3.0` | `MIT` |
| `autoprefixer` | `^10.4.21` | `10.7.1` | `MIT` |
| `esbuild` | `^0.25.0` | `0.25.12` | `MIT` |
| `tailwindcss` | `^4.3.3` | `4.3.5` | `MIT` |
| `tsx` | `^4.21.0` | `4.23.15` | `MIT` |
| `typescript` | `^7.0.2` | `7.0.2` | `Apache-2.0` |

**License Summary:** All direct dependencies use permissive open-source licenses (`MIT`, `Apache-2.0`, `BSD-2-Clause`, `ISC`). **Zero GPL/AGPL copyleft dependencies** are present in `package.json`. Full attribution notices (`THIRD_PARTY_NOTICES.txt`) should be bundled prior to Stage 4 GA distribution.

---

## 2. Trademark, Brand, Font & Third-Party API Terms Review

1. **Brand & Trademark Clearance (`MARCO-POLIT`):**
   - "MARCO-POLIT" is a common dictionary term; prior to public marketing or commercial launch, legal counsel / trademark search should clear the exact stylized mark, target Nice classes (Class 9 / Class 42 SaaS), and chosen domain name (`domain` TBD).
2. **Fonts & Icons:**
   - Icons come from `lucide-react` (`ISC` license — commercial use permitted with copyright notice retained in bundle).
   - System/web typography in `src/index.css` avoids unverified proprietary font files.
3. **AI Model Provider & Integration Terms:**
   - Customers connect their own Gemini, OpenAI, Anthropic, GitHub, Google Drive, or Google Calendar credentials inside `MARCO-POLIT Vault`.
   - MARCO-POLIT must not falsely imply official partnership, endorsement, or co-branding with Google, OpenAI, Anthropic, GitHub, Slack, or Figma. UI labels strictly state `"Official Verified"` (meaning implemented & tested by MARCO-POLIT), `"OAuth Configurable"`, `"Unverified Community Spec"`, or `"Experimental Unreviewed"`.
   - Operator must maintain current API developer terms compliance for each official integration (rate limits, attribution, prohibition on competing foundation-model training).
