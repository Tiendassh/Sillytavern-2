# SillyTavern Preset Creator Guide

Three-part guide for creating SillyTavern presets with AI assistants.

## What This Does

Give these guides to an AI (like Claude) and describe what preset you want. The AI will create a complete, working SillyTavern preset JSON for you.

## Why Custom Presets?

Default SillyTavern settings are generic. Custom presets let you:

- **Get better responses** - Tune temperature/min_p for your specific use case
- **Add features** - Enable NSFW, add dice rolls, insert HTML formatting, create CYOA mechanics
- **Control style** - Force specific tones, genres, or response structures
- **Save time** - Toggle complex instructions on/off instead of rewriting prompts
- **Scale up** - Handle 100K+ token contexts with proper organization

**Example:** Default preset = basic chat. Custom preset = a romance RP system with 10 genre modes, automatic HTML formatting, and NSFW handling.

## The Three Parts

**Part 1: Basics** (90% of users)
- Parameters (temperature, min_p, etc.)
- Jailbreaks for NSFW
- Standard presets

**Part 2: Advanced** (Modular systems)
- 5-40 toggleable modules
- Game mechanics (CYOA, dice, combat)
- HTML formatting
- Genres and stances

**Part 3: Expert** (Mega-presets)
- 40-60+ modules
- Million-token contexts
- Professional organization
- Like [NemoEngine](https://github.com/NemoVonNirgend/NemoEngine/tree/main) in complexity/capability

## How to Use

### Quick Start (Most Users)
1. **Upload ONLY Part 1** to your AI chat
2. Describe what you want: *"Make me a creative writing preset with high variety"*
3. Get your JSON → Import to SillyTavern

### Advanced Users
1. **Upload Parts 1 + 2** for modular systems
2. Ask for specific features: *"Fantasy RPG with dice mechanics and 10 genre toggles"*

### Expert Users
1. **Upload ALL THREE parts** for mega-presets
2. Request complex systems: *"50+ modules with million-token optimization"*

**Rule of thumb:**
- Want basic settings? → Part 1 only
- Want toggleable features? → Parts 1+2
- Want a complete engine? → All 3 parts

The AI will automatically use the instructions from whichever parts you upload.

## Examples

**Simple:** "Make a creative writing preset with high variety"  
→ Uses Part 1, creates basic preset with tuned parameters

**Advanced:** "Build a fantasy RPG preset with dice mechanics and 10 genres"  
→ Uses Parts 1+2, creates modular system with toggles

**Expert:** "Create a mega-preset with 50+ modules and million-token optimization"  
→ Uses all 3 parts, builds complete preset engine

## What You'll Get

The AI will generate a complete JSON file that includes:
- All requested features properly configured
- Prompts automatically placed in the correct context positions (main/nsfw/jailbreak)
- Essential modules pre-enabled and ready to use
- Proper layering for maximum effectiveness (Foundation → History → Recent → Maximum Impact)
- Professional organization and documentation

Just import the JSON to SillyTavern's Prompt Manager and start using it immediately.

## Understanding Prompt Construction

SillyTavern assembles prompts in layers, with position determining influence:

**Foundation (Top)** → Main Prompt, System Instructions  
**Patterns** → Character Description, Personality, Scenario  
**Mid-Context** → Example Messages, World Info, Chat History  
**Recent (Bottom)** → Author's Note, Recent Messages  
**Maximum Impact** → Post-History Instructions (PHI)

Custom presets leverage this layering to put the right instructions in the right places for optimal results.
