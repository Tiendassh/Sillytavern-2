# Guías: Creador de presets de SillyTavern (cha1latte)

Copias de referencia de las tres partes de `cha1latte/sillytavern-preset-creator`
(MIT). Ver `ATTRIBUTION.md` y `LICENSE`.

- `preset_creator_pt1.md` — Parte 1: fundamentos, parámetros y jailbreak.
- `preset_creator_pt2.md` — Parte 2: módulos, mecánicas y estilos.
- `preset_creator_pt3.md` — Parte 3: mega-presets y capas de contexto.

## Conceptos clave usados por el panel

### Layering del prompt (de mayor a menor impacto)
1. **Foundation** — Main Prompt / system instructions (depth 3-4, position 0).
2. **Patterns** — Calidad, CoT, separación de roles (depth 4-5).
3. **Mid-Context** — Módulos opcionales: HTML, juegos, memoria (depth 6-8).
4. **Recent** — Géneros, POV, modificadores (depth 8-10).
5. **Maximum Impact** — Post-History Instructions (PHI, depth 999 + position 1,
   o al final del historial). Aquí se inyecta la PHI NSFW.

### Regla Temperature ↔ Min-P
A mayor temperatura, menor `min_p`. `top_k = 0` salvo estrategia extrema
(`min_p = 0`, `top_k` 60-100). No combinar `repetition_penalty` con
`frequency_penalty`.

| Temp | Min-P | Perfil |
|------|-------|--------|
| 0.3-0.5 | 0.10-0.15 | Enfocado |
| 0.6-0.8 | 0.08-0.10 | Equilibrado |
| 0.85-1.0 | 0.05-0.08 | Creativo coherente (RP) |
| 1.0-1.2 | 0.03-0.05 | Muy creativo |
| 1.2-1.5 | 0.02-0.03 | Experimental |
| 1.4-1.6 | 0 | Extremo (usar top_k 60-100) |

### Estructura de preset JSON de SillyTavern
`{ version, type: "full", data: { temperature, min_p, top_p, top_k,
repetition_penalty, repetition_penalty_range, frequency_penalty,
presence_penalty, openai_max_tokens, openai_max_context, prompts: [{
identifier, name, role, content, injection_position, injection_depth,
injection_order, forbid_overrides }], prompt_order: [{ identifier, enabled }] } }`
