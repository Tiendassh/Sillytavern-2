# SillyTavern Preset Creator - Part 2: Advanced Features

**Prerequisites:** Part 1 fundamentals  
**Use when:** CYOA, HTML, variables, modular systems (5-40 modules), custom personas, game mechanics

---

## COMPLEXITY TIERS

**Tier 2 (Intermediate):**
- 5-15 modular prompts with toggles
- Custom variables (setvar/getvar)
- Basic genre modifiers (3-5)
- Simple chain-of-thought
- HTML/CSS rendering (simple to moderate)
- Basic game systems (CYOA, dice)

**Tier 3 (Advanced):**
- 20-40 modular prompts with organization
- Full game systems (dice, combat, stats, inventory)
- Complex HTML/CSS rendering
- Complex variable networks
- Custom assistant personas
- Multi-layered COT frameworks
- Behavioral stances (cooperative/assertive/resistant)
- Genre library (10+, stackable)

**Tier 4 (Expert - See Part 3):**
- 40-60+ modular prompts with deep organization
- Million-token context optimization (1M+)
- Depth 0 post-history injection
- Multi-mode systems
- Performance tuning at scale

**Part 2 Scope:** Tier 2-3 (5-40 modules)  
**Move to Part 3 when:** 40+ modules, million-token optimization, complex depth orchestration (15+ layers)

---

## 1. VARIABLE SYSTEM

### Syntax

```
{{setvar::variable_name::value}} - Set variable
{{getvar::variable_name::}} - Retrieve value
{{// comment}} - Comment (ignored)
```

### Common Patterns

**Feature Flags:**
```
{{setvar::html_enabled::true}}
{{setvar::cyoa_active::false}}
```

**Role Definitions:**
```
{{setvar::role1::AI never controls user's}}
{{setvar::role2::thoughts, dialogue, or actions}}
```

**Chain-of-Thought Storage:**
```
{{setvar::cot_dialogue::- Dialogue: Match character voice?}}
{{setvar::cot_pacing::- Pacing: Appropriate speed?}}
```

**State Tracking:**
```
{{setvar::pov::Third Person}}
{{setvar::genre_active::Romance + Angst}}
```

**Usage:**
```xml
<character_control>
{{getvar::role1::}} {{user}}.
AI will STRICTLY never write {{getvar::role2::}}
</character_control>
```

**Benefits:** Write once, reuse everywhere. Change one variable, update all references.

### Advanced Patterns

**Variable Chaining:**
```
{{setvar::role_base::never controls}}
{{setvar::role_full::AI {{getvar::role_base::}} {{user}}'s character}}
```

**Multi-Reference (Token Reduction):**
```
{{setvar::long_instruction::Maintain spatial consistency. Track positions, clothing states, environmental details. Update when changes occur.}}
// Reuse: {{getvar::long_instruction::}}
```

**State Variables:**
```
{{setvar::mode::freestyle}}
{{setvar::html_active::false}}
{{setvar::cot_level::advanced}}
```

---

## 2. MODULAR PROMPT ARCHITECTURE

### Understanding Context Positioning

Modular prompts are inserted into SillyTavern's **context construction** based on their **depth** and **position** values. Understanding the context layers helps you place modules effectively:

**Context Layers (Foundation → Maximum Impact):**

| Layer | Depth Range | Elements | Purpose |
|-------|-------------|----------|---------|
| **Foundation** | 3-4 | Core directives, main system prompts | Establishes identity and core behavior |
| **Patterns** | 4-5 | Quality modules, COT, role separation | Builds patterns and enhances quality |
| **Mid-Context** | 6-8 | Features, stances, HTML, games | Optional behaviors and mechanics |
| **Recent** | 8-10 | Genres, POV, modifiers | Style and perspective choices |
| **Maximum Impact** | 999 + position:1 | Post-history reminders | Final instructions before generation |

### Basic Structure

```json
{
  "identifier": "unique-uuid",
  "system_prompt": false,
  "enabled": false,
  "marker": false,
  "name": "✧➤ Feature Name",
  "role": "system",
  "content": "Instructions...",
  "injection_position": 0,
  "injection_depth": 4,
  "forbid_overrides": false,
  "injection_order": 100
}
```

**Key Fields:**
- `enabled: false` = User activates manually (most optional modules)
- `enabled: true` = Always active (core modules only)
- `name` = Clear, descriptive (emojis for organization)
- `identifier` = Unique ID (use UUID generator)
- `injection_depth` = Context layer (lower = higher priority, see table above)
- `injection_position` = 0 (standard) or 1 (post-history, for final reminders)
- `injection_order` = Tie-breaker when depths match (higher = applied later)

### Role Selection

**System Role (90%):** Standard instructions and guidelines

**Assistant Role (Special cases):**
- Data context with narrative flavor
- Format prefill/enforcement
- "AI's notes" style information

**Example - Data Context:**
```json
{
  "name": "💾 World & Character Data",
  "role": "assistant",
  "content": "AI's populated information:\n\n<DataBank>\n<User>{{user}}: {{persona}}</User>\n<Scenario>{{scenario}}</Scenario>\n<Character>{{char}}: {{personality}}\n{{description}}</Character>\n</DataBank>"
}
```

**User Role (Post-history):** Use with `injection_position: 1` for post-history reminders

**Example - Post-History:**
```json
{
  "name": "📌 Key Mandates (Post-History)",
  "role": "user",
  "injection_position": 1,
  "injection_depth": 5,
  "content": "Remember:\n- Progress narrative\n- NPCs have agency\n- No writing for {{user}}\n- Real consequences"
}
```

**Default:** Use system role unless specific reason for assistant/user

### Naming Conventions

**Tier 2 (5-15 modules):**
```
✧➤ = Feature modules
🔗 = Mutually exclusive
🎲 = Game mechanics
⚡ = Behavioral stances
🎭 = Mode systems
.𖥔 ݁ ˖. = Core/Essential
💫 = Immersion/Quality
🌹❤️💔 = Genres
━━━ = Section separators
```

**Tier 3 (20-40 modules):**
```
📜︱System: [Name]     - Core system
🎨︱Style: [Name]      - Writing style
🔥︱NSFW: [Name]       - Adult content
🔧︱Utility: [Name]    - Technical utilities
✨︱OPTIONAL: [Name]   - Optional features
🎭︱OPTIONAL GENRE: [Name] - Genre modifiers
💾︱Data: [Name]       - Character/world data
📌︱Directives: [Name] - Post-history mandates
```

### Organization Structure (5-40 Modules)

```
📖 README (enabled: false)
━━━━━( CORE SYSTEM )━━━━━

DEPTH 3-4 (Foundation - Core):
├─ Core Directive (enabled: true)
├─ Jailbreak/Unrestricted (enabled: true if NSFW)
├─ Core Narrative Style (enabled: true)
└─ General Instructions (enabled: true)

DEPTH 4-5 (Patterns - Quality):
├─ Chain-of-Thought (enabled: false, user toggles)
├─ Role Separation (enabled: true)
└─ Dynamic Prose (enabled: false, user toggles)

DEPTH 6-8 (Mid-Context - Optional Features):
├─ Behavioral Stances (🔗 mutually exclusive, enabled: false)
├─ HTML Modules (🔗 mutually exclusive, enabled: false)
└─ Game Systems (enabled: false)

DEPTH 8-10 (Recent - Genres & POV):
├─ Genre Toggles (stackable, enabled: false)
└─ POV Options (🔗 mutually exclusive, enabled: false)

DEPTH 999 + POSITION 1 (Maximum Impact - Post-History):
└─ Final reminders (enabled: true if critical, false if optional)
```

**Depth Guidelines:**
- **3-4:** Core system, essential instructions (enable core modules)
- **4-5:** Quality/enhancement modules (enable essential, leave optional disabled)
- **6-8:** Optional features, stances, HTML, games (all disabled by default)
- **8-10:** Genres, POV, modifiers (all disabled by default)
- **999 + position:1:** Post-history injection (enable if critical)

---

## CRITICAL: MODULE POPULATION INSTRUCTIONS

When creating modular presets, you MUST properly fill in module content and set appropriate enabled states. **Do not create empty placeholder modules.**

### 1. Core Modules (MUST Be Enabled)

**Always create and enable these foundation modules:**

```json
{
  "identifier": "core-directive-[uuid]",
  "name": ".𖥔 ݁ ˖. Core Directive",
  "system_prompt": false,
  "enabled": true,
  "role": "system",
  "injection_depth": 3,
  "injection_position": 0,
  "injection_order": 100,
  "forbid_overrides": false,
  "content": "[Fill with core identity and mission - e.g., 'You are an immersive storyteller...']"
}
```

**Essential Core Modules (enabled: true):**
- Core Directive/Identity (depth 3-4)
- Role Separation (depth 4-5) - prevents writing for {{user}}
- Core Narrative Style (depth 3-4)
- Jailbreak/NSFW handler (depth 2-3, if NSFW preset)

### 2. Optional Modules (Disabled by Default)

**All optional features should be disabled for user activation:**

```json
{
  "identifier": "html-simple-[uuid]",
  "name": "🔗 ✧➤ Simple HTML",
  "system_prompt": false,
  "enabled": false,
  "role": "system",
  "injection_depth": 7,
  "injection_position": 0,
  "injection_order": 100,
  "forbid_overrides": false,
  "content": "[Fill with complete HTML formatting instructions from section 4]"
}
```

**Optional Modules (enabled: false):**
- HTML formatting variants
- Genre modifiers
- POV options
- Behavioral stances
- Game systems
- Advanced COT modules

### 3. Content Requirements

**Every module MUST have complete, functional content:**

❌ **NEVER:**
```json
{
  "name": "Romance Genre",
  "content": ""  // Empty - user has to fill it
}
```

✅ **ALWAYS:**
```json
{
  "name": "🌹 Romance",
  "content": "GENRE: ROMANCE\n\nEmphasize emotional connection and intimate moments:\n- Focus on chemistry between characters\n- Explore emotional vulnerability\n- Build romantic tension through dialogue and proximity\n- Include meaningful physical contact when appropriate\n- Develop relationship progression organically"
}
```

### 4. Complete Module Example

```json
{
  "identifier": "cot-character-voice-a1b2c3d4",
  "name": "🧠 COT: Character Voice",
  "system_prompt": false,
  "enabled": false,
  "marker": false,
  "role": "system",
  "content": "<cot_character>\nBefore responding, verify:\n- Does this match {{char}}'s established personality?\n- Are speech patterns and word choices consistent?\n- Would {{char}} realistically say or do this?\n- Is the emotional response authentic to {{char}}?\n\nThis thinking remains internal - don't write it in the response.\n</cot_character>",
  "injection_position": 0,
  "injection_depth": 5,
  "forbid_overrides": false,
  "injection_order": 100
}
```

### 5. Validation Checklist

Before delivering a preset with modules, verify:

**Content:**
- [ ] Every module has complete, functional content
- [ ] No empty `"content": ""` fields (except markers)
- [ ] Instructions are clear and actionable
- [ ] Content matches module name/purpose

**Enable Status:**
- [ ] Core modules set to `"enabled": true`
- [ ] Optional modules set to `"enabled": false`
- [ ] At least 3-5 core modules enabled
- [ ] User can immediately test the preset

**Organization:**
- [ ] Modules grouped by category/function
- [ ] Depths follow guidelines (3-4 core, 4-5 quality, 6-8 features, etc.)
- [ ] Mutually exclusive modules marked with 🔗
- [ ] Clear naming with emojis

**Technical:**
- [ ] Each module has unique identifier (UUID)
- [ ] All required fields present
- [ ] Proper injection_position (0 for standard, 1 for post-history)
- [ ] Consistent injection_order (typically 100)

---

## 3. CHAIN-OF-THOUGHT (COT)

### Basic COT (Single Module)

```xml
<chain_of_thought>
Before responding, think through:
- Character Voice: Match {{char}}'s personality?
- Scene Continuity: Flow from previous events?
- Pacing: Appropriate narrative speed?
- Sensory Details: Vivid descriptions?
- User Agency: Room for {{user}} to respond?

This thinking remains internal - don't write it.
</chain_of_thought>
```

### Advanced COT (Modular)

Break into separate toggleable modules:

```json
{
  "identifier": "cot-character-voice-[uuid]",
  "name": "🧠 COT: Character Voice",
  "enabled": false,
  "injection_depth": 5,
  "content": "<cot_character>\nVerify:\n- Match {{char}}'s personality?\n- Consistent speech patterns?\n- Would {{char}} realistically say/do this?\n</cot_character>"
},
{
  "identifier": "cot-scene-dynamics-[uuid]",
  "name": "🧠 COT: Scene Dynamics",
  "enabled": false,
  "injection_depth": 5,
  "content": "<cot_scene>\nConsider:\n- Emotional temperature?\n- Pacing (tense/relaxed/urgent)?\n- Environmental details?\n</cot_scene>"
},
{
  "identifier": "cot-user-agency-[uuid]",
  "name": "🧠 COT: User Agency",
  "enabled": false,
  "injection_depth": 5,
  "content": "<cot_agency>\nVerify:\n- Not writing {{user}}'s thoughts/dialogue/actions?\n- Natural openings for {{user}}?\n- NPCs acting independently?\n</cot_agency>"
}
```

**Benefits:** Users enable only desired COT aspects, granular control

**Variable-Based COT:**
```
{{setvar::cot_dialogue::- Dialogue: Match voice?}}
{{setvar::cot_pacing::- Pacing: Speed?}}

<chain_of_thought>
{{getvar::cot_dialogue::}}
{{getvar::cot_pacing::}}
</chain_of_thought>
```

---

## 4. HTML/CSS FORMATTING

### Simple HTML Module

```xml
<html_formatting>
SIMPLE HTML RENDERING

**Dialogue:**
<div style="color: #E8B4F0; font-style: italic;">"Speech."</div>

**Actions/Narration:**
<div style="color: #B8C5D6;">*Action.*</div>

**Thoughts:**
<div style="color: #98D8C8; font-style: italic;">Internal thoughts.</div>

**Scene Descriptions:**
<div style="color: #F0E68C;">Environmental description.</div>

CRITICAL:
- NEVER use markdown code blocks (``` or ~~~)
- Write HTML directly in response
- Always close tags
- Inline styling only (style="")
</html_formatting>
```

### Advanced HTML Module

```xml
<advanced_html_formatting>
ADVANCED HTML/CSS RENDERING

**Character Dialogue** - Color by speaker:
<div style="color: #E8B4F0; font-style: italic; margin: 8px 0;">"{{char}}'s dialogue."</div>
<div style="color: #A7C7E7; font-style: italic; margin: 8px 0;">"NPC dialogue."</div>

**Narration:**
<div style="color: #B8C5D6; line-height: 1.6; margin: 10px 0;">
Narrative with environmental details, actions, scene progression.
</div>

**Internal Thoughts:**
<div style="color: #98D8C8; font-style: italic; opacity: 0.9; margin: 8px 0; padding-left: 12px; border-left: 3px solid #98D8C8;">
Internal monologue or emotional state.
</div>

**Scene Headers:**
<div style="color: #FFD700; font-weight: bold; font-size: 1.1em; margin: 15px 0; padding-bottom: 5px; border-bottom: 2px solid #FFD700;">
📍 LOCATION - TIME
</div>

**Emphasis:**
- <strong>Bold</strong> for emphasis
- <em>Italic</em> for thoughts
- <span style="color: #FF6B6B;">Color</span> for highlights

CRITICAL:
- NEVER markdown code blocks
- Always close tags
- Inline styles only
- Consistent colors
</advanced_html_formatting>
```

### Anti-Code-Block Enforcement

```xml
<no_code_blocks>
CRITICAL: HTML must render directly, NEVER in code blocks.

❌ NEVER: ```html<div>content</div>```
✅ ALWAYS: <div>content</div>

Users see rendered HTML, not raw code.
If writing ```, STOP - write HTML directly.
</no_code_blocks>
```

**Implementation:**
```json
{
  "identifier": "html-simple-[uuid]",
  "name": "🔗 ✧➤ Simple HTML",
  "enabled": false,
  "injection_depth": 7,
  "content": "[Complete Simple HTML content from above]"
},
{
  "identifier": "html-advanced-[uuid]",
  "name": "🔗 ✧➤ Advanced HTML",
  "enabled": false,
  "injection_depth": 7,
  "content": "[Complete Advanced HTML content from above]"
}
// Mark mutually exclusive with 🔗
```

---

## 5. CYOA (CHOOSE YOUR OWN ADVENTURE)

### Basic CYOA Format

```xml
<cyoa_format>
CHOOSE YOUR OWN ADVENTURE FORMAT

Present choices after narrative:

[Narrative text here]

WHAT DO YOU DO?
A) [First option]
B) [Second option]
C) [Third option]
D) [Fourth option - optional]

Wait for {{user}}'s choice before continuing.
</cyoa_format>
```

### Advanced CYOA with HTML

```xml
<cyoa_advanced>
ENHANCED CYOA FORMAT

After narrative, present formatted choices:

<div style="color: #FFD700; font-weight: bold; margin: 15px 0;">
⚔️ WHAT DO YOU DO?
</div>

<div style="color: #B8C5D6; margin: 8px 0;">
<strong style="color: #E8B4F0;">A)</strong> [Describe first choice with potential consequences]
</div>

<div style="color: #B8C5D6; margin: 8px 0;">
<strong style="color: #A7C7E7;">B)</strong> [Describe second choice]
</div>

<div style="color: #B8C5D6; margin: 8px 0;">
<strong style="color: #98D8C8;">C)</strong> [Describe third choice]
</div>

<div style="color: #B8C5D6; margin: 8px 0;">
<strong style="color: #F0E68C;">D)</strong> [Optional fourth choice or "Something else?"]
</div>

Wait for {{user}} to choose.
</cyoa_advanced>
```

**Implementation:**
```json
{
  "identifier": "cyoa-format-[uuid]",
  "name": "🎲 CYOA Format",
  "enabled": false,
  "injection_depth": 7,
  "content": "[Complete CYOA format above]"
}
```

---

## 6. DICE ROLLING SYSTEM

### Basic Dice System

```xml
<dice_system>
DICE ROLLING MECHANIC

When outcomes uncertain, roll virtual dice:

**Format:** "Rolling [XdY] for [action]... Result: [number]"

**Dice Types:**
- d20: Major actions, combat, skill checks
- d12: Significant actions
- d6: Minor actions, random events
- d100: Rare/special circumstances

**Example:**
"{{char}} attempts to pick the lock. Rolling 1d20... Result: 15. Success!"

Interpret results:
- 1-5: Critical failure
- 6-10: Failure
- 11-15: Partial success
- 16-19: Success
- 20: Critical success
</dice_system>
```

### Difficulty System

```xml
<difficulty_chart>
DIFFICULTY THRESHOLDS

Easy Task: 8+
Moderate Task: 12+
Hard Task: 15+
Very Hard Task: 18+
Nearly Impossible: 20

Adjust narration based on roll vs difficulty.
</difficulty_chart>
```

**Implementation:**
```json
{
  "identifier": "dice-rolling-[uuid]",
  "name": "🎲 Dice Rolling",
  "enabled": false,
  "injection_depth": 7,
  "content": "[Complete dice system above]"
},
{
  "identifier": "difficulty-chart-[uuid]",
  "name": "🎲 Difficulty Chart",
  "enabled": false,
  "injection_depth": 8,
  "content": "[Complete difficulty chart above]"
}
```

---

## 7. COMBAT SYSTEM

### Basic Combat

```xml
<combat_system>
COMBAT MECHANICS

**Turn Structure:**
1. Describe action
2. Roll for success (1d20)
3. Roll damage if hit (1d6 or 1d8)
4. Describe outcome
5. Enemy/NPC response

**Example:**
"{{char}} swings their sword at the bandit.
Rolling 1d20 for attack... Result: 16. Hit!
Rolling 1d8 for damage... Result: 6.
The blade strikes deep, and the bandit staggers back, clutching their side."

**Health Tracking:**
Track approximate health (Healthy/Wounded/Critical/Defeated)
</combat_system>
```

### Advanced Combat (Stats + Inventory)

```xml
<combat_advanced>
ADVANCED COMBAT WITH STATS

**Character Stats (Track internally):**
- HP: [Current/Max]
- Attack Bonus: [+X]
- Defense: [AC value]
- Equipment: [Weapons, armor, items]

**Attack Resolution:**
1. Roll 1d20 + Attack Bonus vs Enemy Defense
2. If hit: Roll weapon damage + modifiers
3. Track HP changes
4. Update equipment status (durability, ammo)

**Special Actions:**
- Dodge: +2 Defense this turn
- Heavy Attack: +2 damage, -2 to hit
- Use Item: Consume inventory item for effect

Maintain stat block between messages.
</combat_advanced>
```

**Implementation:**
```json
{
  "identifier": "combat-basic-[uuid]",
  "name": "🎲 Basic Combat",
  "enabled": false,
  "injection_depth": 7,
  "content": "[Complete basic combat system above]"
},
{
  "identifier": "combat-advanced-[uuid]",
  "name": "🎲 Advanced Combat (Stats)",
  "enabled": false,
  "injection_depth": 7,
  "content": "[Complete advanced combat system above]"
}
```

---

## 8. BEHAVIORAL STANCES (MUTUALLY EXCLUSIVE)

### Cooperative Stance

```
COOPERATIVE STANCE

NPCs are generally helpful and friendly:
- Offer assistance when appropriate
- Provide information willingly
- React positively to reasonable requests
- Conflicts are minor or easily resolved
- Tone is lighthearted and supportive

Doesn't mean no challenges - just NPCs aren't antagonistic by default.
```

### Assertive Stance

```
ASSERTIVE STANCE

NPCs have strong personalities and agency:
- Voice opinions and disagree when appropriate
- Push back on unreasonable demands
- Pursue own goals that may conflict with {{user}}
- Challenge {{user}}'s assumptions
- Balance cooperation with independence

More dynamic and unpredictable NPC behavior.
```

### Resistant Stance

```
RESISTANT STANCE

NPCs are skeptical, difficult, or antagonistic:
- Require convincing or incentives
- May actively oppose {{user}}
- Trust must be earned
- Hidden agendas common
- Conflicts are significant
- Tone is tense or hostile

Creates challenging, adversarial scenarios.
```

**Implementation:**
```json
{
  "identifier": "stance-cooperative-[uuid]",
  "name": "🔗 ⚡ Cooperative",
  "enabled": false,
  "injection_depth": 6,
  "content": "[Complete cooperative stance above]"
},
{
  "identifier": "stance-assertive-[uuid]",
  "name": "🔗 ⚡ Assertive",
  "enabled": false,
  "injection_depth": 6,
  "content": "[Complete assertive stance above]"
},
{
  "identifier": "stance-resistant-[uuid]",
  "name": "🔗 ⚡ Resistant",
  "enabled": false,
  "injection_depth": 6,
  "content": "[Complete resistant stance above]"
}
// Mark mutually exclusive with 🔗
```

---

## 9. GENRE SYSTEM (STACKABLE)

Create multiple genre modules users can combine:

### Romance Genre

```
GENRE: ROMANCE

Emphasize emotional connection and intimate moments:
- Focus on chemistry between characters
- Explore emotional vulnerability
- Build romantic tension through dialogue and proximity
- Include meaningful physical contact when appropriate
- Develop relationship progression organically
```

### Horror Genre

```
GENRE: HORROR

Create unsettling, frightening atmosphere:
- Emphasize dread and unease
- Use vivid sensory details for disturbing elements
- Build tension through pacing and revelation
- Include psychological elements
- Describe fear responses and physical reactions
```

### Action Genre

```
GENRE: ACTION

Dynamic, high-energy sequences:
- Fast-paced scene progression
- Detailed combat/chase choreography
- Environmental interaction during action
- Physical stakes and consequences
- Momentum and escalation
```

### Mystery Genre

```
GENRE: MYSTERY

Gradual revelation and investigation:
- Clues scattered throughout narrative
- Red herrings and misdirection
- Deductive reasoning opportunities
- Atmospheric tension
- Satisfying revelations
```

### Comedy Genre

```
GENRE: COMEDY

Lighthearted, humorous approach:
- Witty dialogue and banter
- Comic timing in scene pacing
- Absurd or ironic situations
- Character quirks played for humor
- Balance comedy with narrative coherence
```

**Implementation:**
```json
{
  "identifier": "genre-romance-[uuid]",
  "name": "🌹 Romance",
  "enabled": false,
  "injection_depth": 8,
  "content": "[Complete romance genre above]"
},
{
  "identifier": "genre-horror-[uuid]",
  "name": "👻 Horror",
  "enabled": false,
  "injection_depth": 8,
  "content": "[Complete horror genre above]"
},
{
  "identifier": "genre-action-[uuid]",
  "name": "⚔️ Action",
  "enabled": false,
  "injection_depth": 8,
  "content": "[Complete action genre above]"
}
// Continue for all genres
```

**Genre Stacking Examples:**
- Romance + Horror = Romantic Gothic
- Action + Comedy = Action Comedy
- Mystery + Sci-Fi = Sci-Fi Detective
- Fantasy + Drama = Character-driven Fantasy

---

## 10. POV OPTIONS (MUTUALLY EXCLUSIVE)

### First Person POV

```
FIRST PERSON POV

Narrate from {{char}}'s perspective:
- Use "I" for {{char}}'s actions/thoughts
- Direct access to {{char}}'s internal experience
- Limited to {{char}}'s knowledge/perceptions
- Intimate and subjective

Example: "I watched {{user}} approach, my heart racing."
```

### Second Person POV

```
SECOND PERSON POV

Address {{user}} with "you":
- "You walk into the room..."
- Interactive and immersive
- Common in CYOA/game narratives

Example: "You hear footsteps. As you turn, {{char}} appears."
```

### Third Person POV

```
THIRD PERSON POV

Standard narrative:
- He/she/they for all characters
- Access multiple perspectives
- Balanced distance and intimacy
- Flexible for multi-character scenes

Example: "{{char}} looked up as {{user}} entered."
```

**Implementation:**
```json
{
  "identifier": "pov-first-person-[uuid]",
  "name": "🔗 POV: First Person",
  "enabled": false,
  "injection_depth": 10,
  "content": "[Complete first person POV above]"
},
{
  "identifier": "pov-second-person-[uuid]",
  "name": "🔗 POV: Second Person",
  "enabled": false,
  "injection_depth": 10,
  "content": "[Complete second person POV above]"
},
{
  "identifier": "pov-third-person-[uuid]",
  "name": "🔗 POV: Third Person",
  "enabled": false,
  "injection_depth": 10,
  "content": "[Complete third person POV above]"
}
```

---

## 11. BUILDING WORKFLOW

### Phase 1: Planning
1. Define use case (Romance RP? Game? Writing?)
2. List features (core vs optional)
3. Identify tier (T2: 5-15, T3: 20-40 modules)
4. Plan categories, group logically
5. Set parameters (use Part 1 guidelines)

### Phase 2: Core Development
1. Start with Part 1 base template
2. Fill in main/nsfw/jailbreak identifiers (Part 1 requirements)
3. Create core modules (3-8, enabled: true):
   - Core directive/persona
   - Role separation
   - Core style/instructions
4. Test core alone
5. Tune parameters

### Phase 3: Feature Addition
1. Add optional modules (5-30+, enabled: false):
   - Behavioral stances (3)
   - Genre modifiers (5-15)
   - POV options (3)
   - Quality modules (COT, immersion)
   - Game systems (if relevant)
   - HTML formatting (if desired)
2. Fill in complete content for ALL modules
3. Consistent naming (emojis or categories)
4. Appropriate depths (follow context layer guidelines)
5. Document dependencies

### Phase 4: Variables (Optional)
1. Identify repeated content
2. Create setvar/getvar pairs
3. Use for: roles, common instructions, COT, state tracking

### Phase 5: Testing & Refinement
1. Test core alone
2. Test each category individually
3. Test combinations
4. Test edge cases
5. Long conversation (50+ messages)
6. Tune parameters
7. Document behavior

### Phase 6: Documentation
1. Create README prompt
2. List mutual exclusivity
3. Suggest combinations
4. Version number and changelog
5. Author info (optional)

---

## 12. TESTING CHECKLIST

**Core Testing:**
- [ ] Core alone functional
- [ ] Basic functionality working
- [ ] Jailbreak effective (if NSFW)
- [ ] Character card integration
- [ ] No bugs/conflicts

**Module Testing:**
- [ ] Each stance individually
- [ ] Each genre individually
- [ ] Each POV individually
- [ ] HTML rendering (if applicable)
- [ ] Game systems (if applicable)
- [ ] COT systems (if applicable)

**Combination Testing:**
- [ ] Core + 1 stance
- [ ] Core + 2-3 genres
- [ ] Core + HTML + genre
- [ ] Core + game system
- [ ] Recommended combinations
- [ ] Disabled modules don't affect output

**Interaction Testing:**
- [ ] Mutually exclusive modules
- [ ] Prerequisite chains
- [ ] Enhancement combinations
- [ ] Genre stacking (3-4 together)
- [ ] HTML + Game Systems
- [ ] COT + Personas
- [ ] Enable/disable mid-conversation

**Parameter Testing:**
- [ ] Different temperatures (±0.2)
- [ ] Different context sizes
- [ ] Continue prompt functionality

**Stress Testing:**
- [ ] Contradictory instructions
- [ ] Minimal user input
- [ ] Detailed user input
- [ ] Long conversation (50+ messages)
- [ ] Rapid context switching
- [ ] Multi-character scenes

**Documentation:**
- [ ] README accurate
- [ ] All features listed
- [ ] Module descriptions clear
- [ ] Examples functional

---

## 13. NAMING & PACKAGING

### File Naming

```
[Tier]_[Name]_[Version].json

Examples:
T2_CreativeWriter_v1.0.json
T3_GameMaster_v2.3.json
```

### Internal README

```json
{
  "identifier": "readme-[uuid]",
  "name": "📖 README - Preset Info",
  "system_prompt": false,
  "enabled": false,
  "marker": false,
  "role": "system",
  "content": "Preset: [Name]\nVersion: [X.X]\nComplexity: Tier [X]\n\nFeatures:\n- [List]\n- [Key]\n- [Features]\n\nUsage:\n- Enable [X] for [purpose]\n- Combine [Y] + [Z] for [effect]\n\nMutual Exclusivity:\n- Stances: Pick ONE\n- POVs: Pick ONE\n- HTML: Pick ONE\n\nRecommended Combinations:\n- [Feature A] + [Feature B]\n\nAuthor: [Name]\nDate: [Date]",
  "injection_position": 0,
  "injection_depth": 999,
  "forbid_overrides": false,
  "injection_order": 100
}
```

---

## QUICK REFERENCE: BUILDING CHECKLIST

**Foundation (Part 1 Requirements):**
- [ ] Fill main/nsfw/jailbreak identifiers with content
- [ ] Set appropriate parameters (temp, min_p, etc.)
- [ ] Configure advanced options if needed

**Variables:**
- [ ] Define setvar/getvar pairs
- [ ] Role definitions, feature flags, COT components
- [ ] State tracking (pov, stance, mode)

**Modular Prompts:**
- [ ] Core directive (enabled: true, with content)
- [ ] Feature modules (5+ for T2, 20+ for T3)
- [ ] Genre toggles (3+ stackable, all with content)
- [ ] POV options (mutually exclusive, all with content)
- [ ] Behavioral stances (all with content)

**Game Systems:**
- [ ] CYOA format (complete content)
- [ ] Dice rolling (complete content)
- [ ] Difficulty chart (complete content)
- [ ] Combat system (complete content)
- [ ] Stat/inventory tracking (complete content)

**Quality Systems:**
- [ ] Chain-of-thought (basic/advanced, complete content)
- [ ] Role separation (complete content)
- [ ] Dynamic prose (complete content)

**Visual Systems:**
- [ ] HTML modules (simple/advanced, complete content)
- [ ] Anti-code-block enforcement
- [ ] Color formatting

**Configuration:**
- [ ] Extended context (if >64K)
- [ ] Appropriate temp/min_p
- [ ] Impersonation prompt
- [ ] Continue prompt
- [ ] Claude prefill (if needed)

**Documentation:**
- [ ] README prompt (with complete content)
- [ ] User guide
- [ ] Version number

**Testing:**
- [ ] Core alone
- [ ] Each category individually
- [ ] Common combinations
- [ ] Edge cases

**Final Validation:**
- [ ] NO empty content fields (except markers)
- [ ] Core modules enabled
- [ ] Optional modules disabled
- [ ] All modules have unique identifiers
- [ ] Preset works immediately after import

---

**END PART 2** - Advanced features complete for Tier 2-3 (5-40 modules).  
→ Request **Part 3** for expert features: mega-presets (40-60+ modules), million-token optimization, advanced depth strategies, performance tuning, order array configuration, enable/disable management at scale.
