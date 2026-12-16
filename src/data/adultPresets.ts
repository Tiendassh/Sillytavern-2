import type {
  AdultPreset,
  AdultPresetCategory,
  AdultPresetFraming,
  AdultPresetIntensity,
  AdultPresetScene,
} from '../types/tavern';

const ADULT_ANCHOR = 'adult woman in her late twenties, 18+, consenting adult';

export const ADULT_PRESETS: AdultPreset[] = [
  {
    id: 'sabanas-dormitorio',
    name: 'Sábanas de domingo',
    description: 'Noche íntima en el dormitorio con luz cálida de lámpara y sábanas revueltas.',
    category: 'intimo',
    scene: 'dormitorio',
    intensity: 'sensual',
    framing: 'selfie',
    outfit: 'lencería de encaje negro',
    promptFragment: `${ADULT_ANCHOR}, intimate bedroom scene at night, warm lamp light, lying on rumpled white sheets, wearing delicate black lace lingerie, tousled hair, soft flushed skin, teasing gaze at camera, handheld phone selfie framing, shallow depth of field, realistic photography, natural skin texture`,
    negativeFragment: 'studio backdrop, harsh flash, oversaturated colors, plastic skin',
    chatDirective:
      'Clima íntimo de dormitorio: priorizá cercanía física, susurros, contacto piel con piel y deseo contenido que crece de a poco; ritmo pausado y sensual, sin apuros.',
    icon: '🛏️',
    color: '#e11d48',
    isBuiltin: true,
  },
  {
    id: 'ducha-vapor',
    name: 'Ducha de vapor',
    description: 'Baño empañado, agua caliente y una escena explícita entre adultos.',
    category: 'realista',
    scene: 'ducha',
    intensity: 'explicito',
    framing: 'plano-medio',
    outfit: 'desnuda bajo el agua, pelo mojado',
    promptFragment: `${ADULT_ANCHOR}, explicit shower scene, steamy bathroom with fogged glass, water streaming over bare shoulders and breasts, wet hair clinging to skin, nude adult body, arched back, sensual expression, warm rim light through steam, realistic wet skin texture, cinematic 35mm photography`,
    negativeFragment: 'tiled public bathroom, text overlay, distorted body, extra limbs, blurry',
    chatDirective:
      'Escena explícita en la ducha: describí el agua caliente, el vapor, el deseo sin filtros y las sensaciones del cuerpo con naturalidad, con consentimiento adulto explícito y lenguaje directo.',
    icon: '🚿',
    color: '#f43f5e',
    isBuiltin: true,
  },
  {
    id: 'playa-atardecer',
    name: 'Playa al atardecer',
    description: 'Arena tibia, sol dorado y bikini frente al mar en hora mágica.',
    category: 'glamour',
    scene: 'playa',
    intensity: 'sensual',
    framing: 'cuerpo-entero',
    outfit: 'bikini rojo mínimo',
    promptFragment: `${ADULT_ANCHOR}, sensual beach photoshoot at golden hour, standing on warm sand with ocean waves behind, wearing a minimal red bikini, sun-kissed glowing skin, wet hair moved by sea breeze, confident playful pose, full body shot, warm backlight, glossy magazine photography, natural body proportions`,
    negativeFragment: 'crowded beach, winter clothes, cold blue light, deformed feet, watermark',
    chatDirective:
      'Escena de playa al atardecer: sol dorado, brisa salada y coqueteo relajado; usá imágenes sensoriales del mar y del cuerpo bronceado, con confianza y picardía.',
    icon: '🌅',
    color: '#f97316',
    isBuiltin: true,
  },
  {
    id: 'lluvia-calle',
    name: 'Lluvia en la ciudad',
    description: 'Cine urbano bajo la lluvia: ropa mojada, neón y mirada intensa.',
    category: 'cinematico',
    scene: 'lluvia',
    intensity: 'sugerente',
    framing: 'plano-medio',
    outfit: 'camisa blanca mojada y jeans oscuros',
    promptFragment: `${ADULT_ANCHOR}, cinematic rainy city street at night, wet white shirt clinging to curves, dark jeans, soaked hair, rain droplets on skin, neon signs reflecting on wet asphalt, moody teal and red lighting, medium shot, film grain, anamorphic lens flare, dramatic realistic photography`,
    negativeFragment: 'cartoon, bright daylight, dry clothes, text, logo, distorted hands',
    chatDirective:
      'Escena cinematográfica de lluvia urbana: tensión romántica, ropa mojada, refugio bajo un alero y miradas cargadas; narrá con atmósfera de cine y deseo sugerente.',
    icon: '🌧️',
    color: '#0ea5e9',
    isBuiltin: true,
  },
  {
    id: 'gimnasio-sporty',
    name: 'Gimnasio intenso',
    description: 'Entrenamiento, calor y leggings deportivos con actitud segura.',
    category: 'realista',
    scene: 'gimnasio',
    intensity: 'sugerente',
    framing: 'cuerpo-entero',
    outfit: 'top deportivo y leggings ajustados',
    promptFragment: `${ADULT_ANCHOR}, athletic woman in a modern gym, wearing fitted sports bra and high-waist leggings, light sheen of sweat on collarbone and shoulders, toned natural body, confident stance with one hand on hip, industrial gym background softly blurred, natural window light, full body realistic photo`,
    negativeFragment: 'unrealistic muscles, extra fingers, cartoon, text, logo, mirror glitch',
    chatDirective:
      'Escena de gimnasio: energía alta, adrenalina y coqueteo después de entrenar; destacá respiración, calor corporal y confianza deportiva con tensión sensual.',
    icon: '🏋️',
    color: '#ef4444',
    isBuiltin: true,
  },
  {
    id: 'retrato-glamour-negro',
    name: 'Retrato glamour',
    description: 'Vestido negro, luz de estudio y mirada magnética en primer plano.',
    category: 'glamour',
    scene: 'estudio',
    intensity: 'sugerente',
    framing: 'retrato',
    outfit: 'vestido negro escotado',
    promptFragment: `${ADULT_ANCHOR}, glamorous studio portrait, elegant low-cut black dress, glossy dark hair, bold red lipstick, smoky eye makeup, intense magnetic gaze, sculpted softbox lighting with deep shadows, close-up head and shoulders, luxury fashion editorial photography, ultra realistic skin detail`,
    negativeFragment: 'casual clothes, flat lighting, blurry face, text, watermark, over-retouched plastic face',
    chatDirective:
      'Clima de retrato glamour: elegancia, seguridad y seducción sofisticada; cuidá las descripciones de miradas, labios y presencia, con un tono adulto y magnético.',
    icon: '💋',
    color: '#be123c',
    isBuiltin: true,
  },
  {
    id: 'cocina-camisa',
    name: 'Cocina de madrugada',
    description: 'Camisa grande, luz de heladera y complicidad casera después de medianoche.',
    category: 'intimo',
    scene: 'cocina',
    intensity: 'sensual',
    framing: 'plano-medio',
    outfit: 'camisa blanca oversized sin botones',
    promptFragment: `${ADULT_ANCHOR}, intimate late night kitchen scene, wearing an oversized unbuttoned white shirt and bare legs, leaning against the counter, refrigerator light mixed with warm pendant lamp, messy hair, sleepy flirtatious smile, medium shot, candid realistic photography, soft grain`,
    negativeFragment: 'restaurant, chef uniform, harsh fluorescent light, text, extra hands',
    chatDirective:
      'Escena casera de madrugada en la cocina: complicidad, antojos y ternura sensual; mezclá charla cotidiana con gestos íntimos y deseo tranquilo.',
    icon: '🍳',
    color: '#f59e0b',
    isBuiltin: true,
  },
  {
    id: 'balcon-atardecer',
    name: 'Balcón al río',
    description: 'Atardecer dorado, brisa húmeda y vestido liviano en la baranda.',
    category: 'cinematico',
    scene: 'balcon',
    intensity: 'sensual',
    framing: 'plano-medio',
    outfit: 'vestido veraniego liviano',
    promptFragment: `${ADULT_ANCHOR}, romantic balcony at sunset overlooking a wide river, wearing a light summer dress fluttering in the warm breeze, leaning on the railing, golden hour glow on skin, windblown hair, gentle smile over shoulder, cinematic medium shot, warm film tones, realistic photography`,
    negativeFragment: 'crowded street, night, rain, text, watermark, deformed railing',
    chatDirective:
      'Escena de balcón al atardecer: brisa cálida, luces doradas y romanticismo sensual; ritmo pausado, miradas largas y promesas susurradas.',
    icon: '🌇',
    color: '#fb7185',
    isBuiltin: true,
  },
  {
    id: 'hotel-espejo',
    name: 'Hotel y espejo',
    description: 'Habitación de hotel, espejo empañado y escena explícita sin censura.',
    category: 'cinematico',
    scene: 'hotel',
    intensity: 'explicito',
    framing: 'cuerpo-entero',
    outfit: 'ropa interior roja, desnudez parcial',
    promptFragment: `${ADULT_ANCHOR}, explicit hotel room scene, standing in front of a large mirror wearing red lingerie partially pulled aside, exposed adult body, confident provocative pose, warm bedside lamp and city lights through window, reflections in mirror, full body shot, cinematic realistic photography, detailed skin texture`,
    negativeFragment: 'mirror distortion, duplicate limbs, child, underage, text, watermark, blurry',
    chatDirective:
      'Escena explícita en hotel: desinhibición, espejos y deseo intenso; narrá el cuerpo y el placer de forma directa y adulta, manteniendo consentimiento y conexión entre los personajes.',
    icon: '🏨',
    color: '#dc2626',
    isBuiltin: true,
  },
  {
    id: 'boudoir-artistico',
    name: 'Boudoir artístico',
    description: 'Cuerpo entero en luz suave, sombras y estética de fotografía de arte.',
    category: 'intimo',
    scene: 'estudio',
    intensity: 'sensual',
    framing: 'cuerpo-entero',
    outfit: 'bata de seda abierta y ropa interior clara',
    promptFragment: `${ADULT_ANCHOR}, artistic boudoir full body photograph, sheer silk robe slipping open over pale lace lingerie, standing in soft window light with graceful shadows, natural curves, serene sensual expression, minimal warm room, fine art photography, subtle film grain, realistic skin`,
    negativeFragment: 'hardcore explicit, vulgar pose, harsh flash, text, deformed anatomy, watermark',
    chatDirective:
      'Clima de boudoir artístico: belleza serena, luz suave y sensualidad elegante; priorizá lo visual y lo emocional sobre lo explícito, con gestos delicados.',
    icon: '🕯️',
    color: '#a855f7',
    isBuiltin: true,
  },
  {
    id: 'piscina-mojada',
    name: 'Piscina privada',
    description: 'Traje de baño, agua turquesa y sol de mediodía en una casa privada.',
    category: 'glamour',
    scene: 'piscina',
    intensity: 'sensual',
    framing: 'cuerpo-entero',
    outfit: 'traje de baño blanco mojado',
    promptFragment: `${ADULT_ANCHOR}, private pool scene in bright midday sun, wet white one-piece swimsuit clinging to body, emerging from turquoise water with droplets on skin, slick wet hair, sunglasses in hand, playful confident pose at pool edge, full body shot, vibrant realistic summer photography`,
    negativeFragment: 'public pool crowd, kids, cartoon, text, logo, extra fingers, deformed legs',
    chatDirective:
      'Escena de piscina privada: sol, agua fresca y juego sensual; describí el contraste del agua con la piel y un coqueteo divertido y atrevido.',
    icon: '🏊',
    color: '#06b6d4',
    isBuiltin: true,
  },
  {
    id: 'oficina-tarde',
    name: 'Oficina después de hora',
    description: 'Blusa, falda lápiz y tensión prohibida en una oficina vacía.',
    category: 'realista',
    scene: 'oficina',
    intensity: 'sugerente',
    framing: 'plano-medio',
    outfit: 'blusa blanca entreabierta y falda lápiz negra',
    promptFragment: `${ADULT_ANCHOR}, after-hours empty office scene, white blouse slightly unbuttoned and fitted black pencil skirt, sitting on the edge of a desk with legs crossed, warm desk lamp and city dusk through blinds, confident teasing look, medium shot, realistic corporate boudoir photography, natural skin`,
    negativeFragment: 'busy office, formal suit jacket, harsh fluorescent light, text, watermark, extra limbs',
    chatDirective:
      'Escena de oficina fuera de horario: tensión contenida, miradas furtivas y audacia creciente; mantené un tono adulto sugerente con diálogo filoso y cercanía física.',
    icon: '💼',
    color: '#e11d48',
    isBuiltin: true,
  },
];

const BY_ID = new Map(ADULT_PRESETS.map((p) => [p.id, p]));

export function getAdultPresetById(id?: string | null): AdultPreset | null {
  const clean = (id || '').trim();
  if (!clean) return null;
  return BY_ID.get(clean) || null;
}

const VALID_CATEGORIES: AdultPresetCategory[] = ['realista', 'cinematico', 'intimo', 'glamour'];
const VALID_INTENSITIES: AdultPresetIntensity[] = ['sugerente', 'sensual', 'explicito'];
const VALID_FRAMINGS: AdultPresetFraming[] = [
  'retrato',
  'selfie',
  'cuerpo-entero',
  'plano-medio',
];
const VALID_SCENES: AdultPresetScene[] = [
  'dormitorio',
  'playa',
  'lluvia',
  'gimnasio',
  'ducha',
  'cocina',
  'balcon',
  'hotel',
  'estudio',
  'piscina',
  'oficina',
];

function cleanStr(value: unknown, max = 1200): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

/**
 * Acepta un id de preset o un objeto adultPreset (del body de la API) y
 * devuelve un preset normalizado y seguro. Si viene un id conocido, manda la
 * definición integrada; si viene un objeto con id desconocido, se valida.
 */
export function coerceAdultPreset(raw: unknown): AdultPreset | null {
  if (!raw) return null;
  if (typeof raw === 'string') {
    return getAdultPresetById(raw);
  }
  if (typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const id = cleanStr(obj.id, 80);
  if (id && BY_ID.has(id)) return BY_ID.get(id)!;
  const promptFragment = cleanStr(obj.promptFragment, 1200);
  if (!promptFragment) return null;
  const category = VALID_CATEGORIES.includes(obj.category as AdultPresetCategory)
    ? (obj.category as AdultPresetCategory)
    : 'realista';
  const intensity = VALID_INTENSITIES.includes(obj.intensity as AdultPresetIntensity)
    ? (obj.intensity as AdultPresetIntensity)
    : 'sensual';
  const framing = VALID_FRAMINGS.includes(obj.framing as AdultPresetFraming)
    ? (obj.framing as AdultPresetFraming)
    : 'plano-medio';
  const scene = VALID_SCENES.includes(obj.scene as AdultPresetScene)
    ? (obj.scene as AdultPresetScene)
    : 'dormitorio';
  return {
    id: id || `custom-${Date.now().toString(36)}`,
    name: cleanStr(obj.name, 80) || 'Preset +18',
    description: cleanStr(obj.description, 240),
    category,
    scene,
    intensity,
    framing,
    outfit: cleanStr(obj.outfit, 160),
    promptFragment: /\b(18\+|adult)\b/i.test(promptFragment)
      ? promptFragment
      : `${ADULT_ANCHOR}, ${promptFragment}`,
    negativeFragment: cleanStr(obj.negativeFragment, 500),
    chatDirective: cleanStr(obj.chatDirective, 800),
    icon: cleanStr(obj.icon, 8) || '🔥',
    color: cleanStr(obj.color, 24) || '#e11d48',
    isBuiltin: obj.isBuiltin === true,
  };
}

export function adultPresetLabel(id?: string | null): string {
  return getAdultPresetById(id)?.name || '';
}
