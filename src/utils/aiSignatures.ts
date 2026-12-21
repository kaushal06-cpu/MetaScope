import type {
  AiDetectionReport,
  AiDetectionSignal,
  AiVerdict,
  MediaCategory,
} from '../types/metadata';

export interface AiToolSignature {
  id: string;
  name: string;
  family: string;
  categories: MediaCategory[];
  pattern: RegExp;
  strength: 'strong' | 'moderate' | 'weak';
  weight: number;
  /** True when the token is ambiguous / weak and must be corroborated by a second AI signal */
  requiresCorroboration?: boolean;
  note: string;
}

/**
 * Shared, deterministic AI-generator signature catalog (zero network calls, runs in both Node & Browser).
 * Must ONLY be matched against authoritative provenance/generator metadata fields — NEVER captions,
 * descriptions, titles, keywords, comments, IPTC free text, document body text, or raw file-byte samples.
 */
export const AI_TOOL_SIGNATURES: AiToolSignature[] = [
  // ---- Provenance standards (IPTC DigitalSourceType / C2PA) ----
  {
    id: 'iptc-trained-algorithmic',
    name: 'Trained Algorithmic Media (IPTC)',
    family: 'IPTC / C2PA',
    categories: ['image', 'video', 'audio', 'document', 'generic'],
    pattern: /trainedAlgorithmicMedia|compositeWithTrainedAlgorithmicMedia/i,
    strength: 'strong',
    weight: 60,
    note: 'Standard IPTC DigitalSourceType marker declaring content created or composited by a generative AI model.',
  },
  {
    id: 'iptc-algorithmic-media',
    name: 'Algorithmic / Synthetic Media (IPTC)',
    family: 'IPTC / C2PA',
    categories: ['image', 'video', 'audio', 'document', 'generic'],
    pattern: /cv\.iptc\.org\/newscodes\/digitalsourcetype\/(?:algorithmicMedia|compositeSynthetic)/i,
    strength: 'strong',
    weight: 52,
    note: 'IPTC DigitalSourceType indicates algorithmically generated or synthetic media.',
  },
  {
    id: 'synthid-marker',
    name: 'Google SynthID',
    family: 'Google DeepMind',
    categories: ['image', 'video', 'audio', 'document', 'generic'],
    pattern: /\bSynthID\b|trainedAlgorithmicMedia.*Google|Google\s+(?:Imagen|Veo|Lyria)/i,
    strength: 'strong',
    weight: 58,
    note: 'Authoritative field references Google SynthID, Imagen, Veo, or Lyria generative provenance.',
  },

  // ---- Image Generators ----
  {
    id: 'comfyui',
    name: 'ComfyUI',
    family: 'Stable Diffusion / Flux',
    categories: ['image', 'video', 'generic'],
    pattern: /"KSampler"|"CLIPTextEncode"|"CheckpointLoaderSimple"|"VAEDecode"|"class_type"\s*:\s*"(?:KSampler|UNETLoader|DualCLIPLoader|LoraLoader)/i,
    strength: 'strong',
    weight: 62,
    note: 'Embedded ComfyUI node-graph workflow JSON detected.',
  },
  {
    id: 'a1111-sd',
    name: 'Stable Diffusion (A1111 / Forge)',
    family: 'Stable Diffusion',
    categories: ['image', 'generic'],
    pattern: /Steps:\s*\d{1,3},\s*Sampler:\s*[^,\n]+,\s*CFG scale:\s*[\d.]+/i,
    strength: 'strong',
    weight: 62,
    note: 'Classic Automatic1111 / SD.Next / Forge generation parameters chunk found.',
  },
  {
    id: 'sd-negative-prompt',
    name: 'Stable Diffusion Parameters',
    family: 'Stable Diffusion',
    categories: ['image', 'generic'],
    pattern: /Negative prompt:\s*[^\n]{2,200}|Model hash:\s*[a-f0-9]{8,12}/i,
    strength: 'strong',
    weight: 50,
    note: 'Prompt/negative-prompt or model-hash metadata characteristic of diffusion pipelines.',
  },
  {
    id: 'novelai',
    name: 'NovelAI',
    family: 'NovelAI Diffusion',
    categories: ['image', 'generic'],
    pattern: /\bNovelAI\b|"signed_hash"\s*:\s*"[A-Za-z0-9+/=]{20,}"/i,
    strength: 'strong',
    weight: 58,
    note: 'NovelAI diffusion generator marker found in authoritative field.',
  },
  {
    id: 'invokeai',
    name: 'InvokeAI',
    family: 'Stable Diffusion',
    categories: ['image', 'generic'],
    pattern: /invokeai_metadata|sd-metadata|"app_version"\s*:\s*"[2345]\.\d+.*invoke/i,
    strength: 'strong',
    weight: 56,
    note: 'InvokeAI generation metadata block found.',
  },
  {
    id: 'fooocus',
    name: 'Fooocus',
    family: 'Stable Diffusion XL',
    categories: ['image', 'generic'],
    pattern: /\bFooocus\b|sharpness.*guidance_scale.*adm_scaler/i,
    strength: 'strong',
    weight: 54,
    note: 'Fooocus SDXL parameter metadata found.',
  },
  {
    id: 'midjourney',
    name: 'Midjourney',
    family: 'Midjourney',
    categories: ['image', 'video', 'generic'],
    pattern: /\bMidjourney\b|Job ID:\s*[a-f0-9-]{20,}|--ar\s+\d+:\d+.*--v\s*\d/i,
    strength: 'strong',
    weight: 56,
    note: 'Midjourney identifier found in authoritative generator metadata.',
  },
  {
    id: 'openai-dalle',
    name: 'OpenAI (DALL·E / GPT Image)',
    family: 'OpenAI',
    categories: ['image', 'video', 'document', 'code', 'generic'],
    pattern: /\bDALL[·\- ]?E\b|GPT[\s\-]?Image[\s\-]?1|ChatGPT\s+Image|Truepic.*OpenAI|OpenAI\s+API\s+Media|c2pa.*openai/i,
    strength: 'strong',
    weight: 58,
    note: 'OpenAI image/media generation provenance marker found in authoritative metadata.',
  },
  {
    id: 'adobe-firefly',
    name: 'Adobe Firefly',
    family: 'Adobe',
    categories: ['image', 'video', 'document', 'generic'],
    pattern: /Adobe\s+Firefly|firefly\.adobe\.com|Generative\s+(?:Fill|Expand).*Adobe|trainedAlgorithmicMedia.*Adobe/i,
    strength: 'strong',
    weight: 55,
    note: 'Adobe Firefly generative AI credential or software marker found.',
  },
  {
    id: 'flux-bfl',
    name: 'FLUX (Black Forest Labs)',
    family: 'Black Forest Labs',
    categories: ['image', 'video', 'generic'],
    pattern: /Black\s+Forest\s+Labs|\bFLUX[\s._-]?(?:1|pro|dev|schnell|kontext)\b/i,
    strength: 'strong',
    weight: 54,
    note: 'Black Forest Labs FLUX generator marker found in authoritative metadata.',
  },
  {
    id: 'ideogram',
    name: 'Ideogram',
    family: 'Ideogram AI',
    categories: ['image', 'generic'],
    pattern: /\bIdeogram(?:\s*AI|\s*v\d|\s*\d\.\d)?\b/i,
    strength: 'weak',
    weight: 22,
    requiresCorroboration: true,
    note: 'Weak/ambiguous generator name (Ideogram) — requires a second corroborating AI signal.',
  },
  {
    id: 'leonardo-ai',
    name: 'Leonardo.ai',
    family: 'Leonardo AI',
    categories: ['image', 'video', 'generic'],
    pattern: /leonardo\.ai|Leonardo\s+AI|Phoenix\s+Model.*Leonardo/i,
    strength: 'strong',
    weight: 50,
    note: 'Leonardo.ai generator metadata detected in authoritative field.',
  },
  {
    id: 'stability-ai',
    name: 'Stability AI / SDXL',
    family: 'Stability AI',
    categories: ['image', 'audio', 'video', 'generic'],
    pattern: /Stability\s*AI|\bSDXL\b|\bStable\s+(?:Diffusion|Audio|Video)\b|DreamStudio/i,
    strength: 'strong',
    weight: 48,
    note: 'Stability AI model/product signature found in authoritative field.',
  },
  {
    id: 'bing-designer',
    name: 'Microsoft Designer / Bing Image Creator',
    family: 'Microsoft',
    categories: ['image', 'generic'],
    pattern: /Bing\s+Image\s+Creator|Microsoft\s+Designer|Generated\s+with\s+AI.*Microsoft/i,
    strength: 'strong',
    weight: 52,
    note: 'Microsoft Designer / Bing Image Creator marker found in authoritative field.',
  },
  {
    id: 'recraft-civitai',
    name: 'Recraft / Civitai / SeaArt / Krea',
    family: 'Generative Platform',
    categories: ['image', 'generic'],
    pattern: /\brecraft\.ai\b|\bRecraft\s+V\d\b|\bcivitai\b|\bSeaArt\b|\bTensor\.Art\b|\bKrea\.ai\b|\bNightCafe\b/i,
    strength: 'moderate',
    weight: 44,
    note: 'AI image generation platform name detected in authoritative metadata.',
  },
  {
    id: 'grok-meta-ai',
    name: 'Meta AI / Grok Aurora',
    family: 'Foundation Model',
    categories: ['image', 'video', 'generic'],
    pattern: /Imagine\s+with\s+Meta\s+AI|Made\s+with\s+Meta\s+AI|Grok\s+Aurora|xAI\s+Grok/i,
    strength: 'strong',
    weight: 54,
    note: 'Meta AI or xAI Grok media generation marker detected in authoritative field.',
  },
  {
    id: 'fal-ai',
    name: 'fal.ai',
    family: 'Generative Platform',
    categories: ['image', 'video', 'audio', 'generic'],
    pattern: /\bfal\.ai\b|\bai\.fal\.info\b/i,
    strength: 'strong',
    weight: 56,
    note: 'fal.ai generative platform identifier detected in authoritative provenance metadata.',
  },

  // ---- Video Generators ----
  {
    id: 'sora',
    name: 'OpenAI Sora',
    family: 'OpenAI',
    categories: ['video', 'generic'],
    pattern: /\bSora\b.*(?:OpenAI|generated)|OpenAI\s+Sora|sora\.com|\bSora\b/i,
    strength: 'weak',
    weight: 22,
    requiresCorroboration: true,
    note: 'Weak/ambiguous video generator name (Sora) — requires a second corroborating AI signal.',
  },
  {
    id: 'runway',
    name: 'Runway (Gen-2 / Gen-3 / Gen-4)',
    family: 'RunwayML',
    categories: ['video', 'image', 'generic'],
    pattern: /runwayml|Runway\s+Gen-[234]|Made\s+with\s+Runway/i,
    strength: 'strong',
    weight: 55,
    note: 'Runway generative video marker found in authoritative encoder/software metadata.',
  },
  {
    id: 'kling-luma-hailuo',
    name: 'Kling / Luma / Hailuo',
    family: 'AI Video Platform',
    categories: ['video', 'generic'],
    pattern: /\bKling\s*AI\b|Luma\s+Dream\s+Machine|\bHailuo\s*AI\b|\bMiniMax\s+Video\b|\bHaiper\b/i,
    strength: 'strong',
    weight: 54,
    note: 'AI video generator signature detected in authoritative encoder metadata.',
  },
  {
    id: 'pika-weak',
    name: 'Pika',
    family: 'AI Video Platform',
    categories: ['video', 'generic'],
    pattern: /\bPika\s*(?:Art|Labs|\d\.\d)?\b/i,
    strength: 'weak',
    weight: 20,
    requiresCorroboration: true,
    note: 'Weak/ambiguous name (Pika) — requires a second corroborating AI signal.',
  },
  {
    id: 'heygen-synthesia',
    name: 'HeyGen / Synthesia / Hedra',
    family: 'AI Avatar Video',
    categories: ['video', 'generic'],
    pattern: /\bHeyGen\b|\bSynthesia\b|\bHedra\b|Created\s+with\s+(?:HeyGen|Synthesia)/i,
    strength: 'strong',
    weight: 54,
    note: 'AI avatar/presenter video platform marker found in authoritative metadata.',
  },
  {
    id: 'did-weak',
    name: 'D-ID',
    family: 'AI Avatar Video',
    categories: ['video', 'generic'],
    pattern: /\bD-ID\b/i,
    strength: 'weak',
    weight: 20,
    requiresCorroboration: true,
    note: 'Weak/ambiguous name (D-ID) — requires a second corroborating AI signal.',
  },
  {
    id: 'open-video-gen',
    name: 'Open-Weight Video Model (Wan / Hunyuan / LTX)',
    family: 'Open Video Model',
    categories: ['video', 'generic'],
    pattern: /\bCogVideoX?\b|\bHunyuanVideo\b|\bLTX-?Video\b|\bWan2\.\d\b|\bAnimateDiff\b/i,
    strength: 'strong',
    weight: 52,
    note: 'Open-weight video generation model tag found in authoritative metadata.',
  },

  // ---- Audio Generators ----
  {
    id: 'suno-udio',
    name: 'Suno / Udio',
    family: 'AI Music',
    categories: ['audio', 'video', 'generic'],
    pattern: /\bSuno(?:\s+AI|\s+v\d|\s+Music|\.com)?\b|\bUdio(?:\s+AI|\.com)?\b|made\s+with\s+(?:suno|udio)/i,
    strength: 'strong',
    weight: 58,
    note: 'Suno or Udio AI music generator tag detected in authoritative encoder metadata.',
  },
  {
    id: 'elevenlabs',
    name: 'ElevenLabs',
    family: 'AI Voice / TTS',
    categories: ['audio', 'video', 'generic'],
    pattern: /\bElevenLabs\b|elevenlabs\.io|Generated\s+by\s+ElevenLabs/i,
    strength: 'strong',
    weight: 58,
    note: 'ElevenLabs voice synthesis marker detected in authoritative encoder metadata.',
  },
  {
    id: 'ai-tts-music',
    name: 'AI Speech / Music Engine',
    family: 'AI Audio',
    categories: ['audio', 'generic'],
    pattern: /\bMusicGen\b|\bAudioCraft\b|\bRiffusion\b|\bBoomy\b|\bAIVA\b|\bMubert\b|\bPlay\.?ht\b|\bMurf\.?ai\b|\bFish\s+Audio\b|\bXTTS\b|\bTortoise-TTS\b|\bBark\s+TTS\b|\bOpenAI\s+TTS\b/i,
    strength: 'strong',
    weight: 52,
    note: 'AI speech synthesis or music generation engine referenced in authoritative encoder metadata.',
  },

  // ---- Document / Presentation Authoring Tools (authoritative Creator/Producer only) ----
  {
    id: 'doc-ai-tools',
    name: 'AI Writing / Presentation Platform',
    family: 'AI Document Tool',
    categories: ['document', 'generic'],
    pattern: /\bGamma\.app\b|\bTome\.app\b|\bBeautiful\.ai\b|\bNotebookLM\b|\bCanva\s+Magic\b|\bJasper\.ai\b|\bAnthropic\s+Claude\b|\bDeepSeek\b/i,
    strength: 'strong',
    weight: 46,
    note: 'Document creator/producer metadata references an AI authoring or presentation platform.',
  },
  {
    id: 'doc-weak-names',
    name: 'Perplexity / ChatGPT (authoring field)',
    family: 'AI Document Tool',
    categories: ['document', 'generic'],
    pattern: /\bPerplexity\b|\bChatGPT\b/i,
    strength: 'weak',
    weight: 20,
    requiresCorroboration: true,
    note: 'Weak/ambiguous tool name (Perplexity/ChatGPT) in document header — requires a second corroborating AI signal.',
  },

  // ---- Code Attribution Comments (explicit comment lines only) ----
  {
    id: 'code-ai-comment',
    name: 'AI Coding Assistant Attribution',
    family: 'AI Code',
    categories: ['code'],
    pattern: /(?:generated|written|created|authored|produced|suggested)\s+(?:by|with|using)\s+(?:chatgpt|gpt-?[345o]|openai|claude|anthropic|gemini|bard|copilot|github\s+copilot|cursor|windsurf|codeium|deepseek|v0|bolt\.new|lovable|replit\s+ai|ai\s+assistant|an?\s+llm)/i,
    strength: 'strong',
    weight: 60,
    note: 'Explicit AI code-generation attribution comment detected.',
  },

  // ---- Archive / Binary AI Model & Artifact Traces ----
  {
    id: 'ai-model-weights',
    name: 'AI Model Weight File',
    family: 'ML Artifact',
    categories: ['archive', 'binary'],
    pattern: /\.safetensors\b|\.gguf\b|\.ckpt\b|comfyui|stable-diffusion|whisper\.cpp|ollama/i,
    strength: 'moderate',
    weight: 38,
    note: 'Archive/binary header references generative AI model weight files or runtime artifacts.',
  },
  {
    id: 'ml-framework-weak',
    name: 'ML Framework Token (transformers / huggingface)',
    family: 'ML Artifact',
    categories: ['archive', 'binary'],
    pattern: /\b(?:transformers|huggingface)\b/i,
    strength: 'weak',
    weight: 16,
    requiresCorroboration: true,
    note: 'Weak/ambiguous ML framework reference (transformers/huggingface) — requires a second corroborating AI signal.',
  },
];

/**
 * Common diffusion-native output dimensions (width × height).
 * NEVER scored — shown strictly as an informational neutral note only.
 */
export const DIFFUSION_NATIVE_DIMS = new Set([
  '512x512', '768x768', '1024x1024', '1024x1792', '1792x1024',
  '1024x1536', '1536x1024', '832x1216', '1216x832', '896x1152', '1152x896',
  '768x1344', '1344x768', '640x1536', '1536x640', '1024x576', '576x1024',
  '1280x768', '768x1280', '1408x768', '768x1408', '1152x768', '768x1152',
  '1200x1200', '1456x816', '816x1456', '928x1152', '1152x928',
  '1088x1088', '1248x832', '832x1248', '1376x768', '768x1376',
]);

export const METADATA_EVIDENCE_TOOLTIP =
  'Counts authoritative metadata cues only (IPTC/C2PA/generator fields vs. unverified camera fields). This is NOT a statistical probability that pixels or text were AI-generated.';

export const METHODOLOGY_NOTE =
  'MetaScope separates three independent layers: (A) authoritative provenance metadata, (B) cryptographic C2PA signature & trust-list verification, and (C) local probabilistic content analysis (images and sampled video frames only). Captions, descriptions, titles, keywords, comments, document body text, and raw file-byte samples ARE scanned for generator mentions, but reported strictly as informational notes (never scored as provenance verdicts) to avoid false positives. Metadata can be stripped, copied, or forged; classifiers can err in both directions. Unverified camera EXIF never proves capture origin.';

const DEFAULT_CHECKED = [
  'Authoritative EXIF/XMP Software, CreatorTool & DigitalSourceType tags',
  'IPTC DigitalSourceType URI / controlled vocabulary',
  'PNG tEXt / iTXt / zTXt parameters, prompt & workflow chunks',
  'Cryptographic C2PA signature, asset hash binding & official trust-list validation (@contentauth/c2pa-node)',
  'Container encoder tags (video/audio/document producer & creator)',
  'Image captions, descriptions, titles, keywords, comments & IPTC free text (informational only — not scored)',
  'Document body text sample & bounded raw file-byte sample for generator names (informational only — not scored)',
  'Local ONNX visual classifier (images & sampled video frames; probabilistic with uncertain band)',
  'Camera EXIF / MakerNote / lens / GPS presence (advisory only)',
];

const DEFAULT_NOT_CHECKED = [
  'Proprietary closed-source invisible watermarks (e.g., Google SynthID decoders are not publicly available)',
  'Public Adobe Trustmark invisible watermark (skipped unless operator configures local TRUSTMARK_MODEL_PATH)',
  'Audio AI-synthesis content classification (audio content analysis not supported — metadata/tags only)',
  'Statistical AI text or source-code classification (intentionally disabled because text detectors are unreliable and biased)',
  'External online C2PA OCSP revocation lookups or remote manifests (disabled by default so files stay local)',
];

const DEFAULT_FAILURE_REASONS = [
  'Stripped metadata: messaging apps, screenshots, and social platforms remove EXIF, XMP, and C2PA manifests.',
  'Copied or forged metadata: tools such as ExifTool can copy camera EXIF onto an AI output or inject fake AI tags onto another image.',
  'Re-encoding & resizing: saving as JPEG/MP4/PNG, cropping, taking screenshots, or WhatsApp/Instagram compression degrades both metadata and pixel-classifier accuracy.',
  'New or unseen generators: classifiers trained on past generators may miss outputs from newer models or heavily post-processed images.',
  'Hybrid or edited media: captured photos edited with generative fill/expand can carry both camera metadata and AI tags.',
  'Classifier errors: probabilistic models produce both false positives and false negatives; scores inside the uncertain band (0.35–0.65) are reported as Inconclusive.',
];

export function scoreAndBuildAiReport(params: {
  signals: AiDetectionSignal[];
  detectedTool: string | null;
  detectedFamily: string | null;
  analyzedScope: string;
  category?: MediaCategory;
  c2paStatus?: 'none' | 'present_unverified' | 'verified';
  checkedItems?: string[];
  notCheckedItems?: string[];
  failureReasons?: string[];
}): AiDetectionReport {
  const {
    signals,
    detectedTool,
    detectedFamily,
    analyzedScope,
    category,
    c2paStatus = 'none',
    checkedItems = DEFAULT_CHECKED,
    notCheckedItems = DEFAULT_NOT_CHECKED,
    failureReasons = DEFAULT_FAILURE_REASONS,
  } = params;

  // Separate weak/corroboration-required AI cues from standalone authoritative AI markers
  const standaloneAiSignals = signals.filter(
    (s) => s.direction === 'ai' && !s.requiresCorroboration
  );
  const weakAiSignals = signals.filter(
    (s) => s.direction === 'ai' && Boolean(s.requiresCorroboration)
  );
  // Weak signals only count toward AI markers when corroborated by at least one OTHER AI signal
  const totalDistinctAiCandidates = standaloneAiSignals.length + weakAiSignals.length;
  const corroboratedWeakSignals = totalDistinctAiCandidates >= 2 ? weakAiSignals : [];
  const activeAiSignals = [...standaloneAiSignals, ...corroboratedWeakSignals];
  const uncorroboratedWeakSignals = totalDistinctAiCandidates >= 2 ? [] : weakAiSignals;

  const hasVerifiedC2paCamera = c2paStatus === 'verified' && signals.some(
    (s) => s.id === 'c2pa-camera-generator' && s.direction === 'human'
  );
  const cameraOrHumanSignals = signals.filter((s) => s.direction === 'human');

  // If weak signals were uncorroborated, expose them as neutral informational notes (not counted as AI markers)
  const normalizedSignals: AiDetectionSignal[] = signals.map((s) => {
    if (s.direction === 'ai' && s.requiresCorroboration && totalDistinctAiCandidates < 2) {
      return {
        ...s,
        direction: 'neutral' as const,
        weight: 0,
        detail: `${s.detail} Ignored for verdict because it lacks a second corroborating AI signal.`,
      };
    }
    return s;
  });

  const aiSignalsCount = activeAiSignals.length;
  const humanSignalsCount = cameraOrHumanSignals.length;
  const hasAiMarkers = aiSignalsCount > 0;
  const hasCameraMarkers = humanSignalsCount > 0;

  // Calculate advisory metadata evidence score (null when there is no provenance data)
  const aiWeight = activeAiSignals.reduce((acc, s) => acc + s.weight, 0);
  const humanWeight = cameraOrHumanSignals.reduce((acc, s) => acc + s.weight, 0);
  let score: number | null = null;
  if (hasAiMarkers && hasCameraMarkers) {
    // Keep evidence score visibly elevated/ambiguous — never let camera tags erase AI markers
    score = Math.max(50, Math.min(95, 60 + Math.round((aiWeight - Math.min(humanWeight, 30)) * 0.35)));
  } else if (hasAiMarkers) {
    score = Math.min(100, Math.max(60, 60 + Math.round(aiWeight * 0.5)));
  } else if (hasCameraMarkers) {
    // Unverified camera EXIF stays advisory; only verified C2PA reaches low score
    score = hasVerifiedC2paCamera ? 10 : Math.max(25, 45 - Math.min(20, humanSignalsCount * 4));
  }

  let verdict: AiVerdict;
  let verdictLabel: string;
  let confidence: AiDetectionReport['confidence'];
  let summary: string;

  // Keep effective detectedTool aligned — don't report an uncorroborated weak name as the detected tool
  const effectiveTool = hasAiMarkers ? detectedTool : null;
  const effectiveFamily = hasAiMarkers ? detectedFamily : null;

  const disallowCameraVerdict =
    category === 'audio' || category === 'document' || category === 'video';

  if (hasAiMarkers && hasCameraMarkers && !disallowCameraVerdict) {
    verdict = 'conflicting_signals';
    verdictLabel = effectiveTool
      ? `Conflicting Signals (${effectiveTool} + Camera Data)`
      : 'Conflicting Signals (AI + Camera Metadata)';
    confidence = 'medium';
    summary =
      'Both AI generator/provenance markers and camera/hardware metadata were found. This may indicate copied/forged camera EXIF on an AI output, a real photo edited with generative AI, or injected AI tags. Neither signal cancels the other.';
  } else if (hasAiMarkers) {
    const hasUnverifiedC2paAi =
      c2paStatus === 'present_unverified' &&
      activeAiSignals.some((s) => s.id === 'c2pa-ai-generator');
    verdict = 'ai_markers_found';
    verdictLabel = effectiveTool
      ? hasUnverifiedC2paAi
        ? `AI Markers Found (${effectiveTool} — declared in C2PA manifest, signature not verified)`
        : `AI Markers Found (${effectiveTool})`
      : hasUnverifiedC2paAi
        ? 'AI Markers Found (declared in C2PA manifest, signature not verified)'
        : 'AI Markers Found';
    confidence = 'high';
    summary = hasUnverifiedC2paAi
      ? `AI generation is declared in C2PA manifest, signature not verified${effectiveTool ? ` (${effectiveTool})` : ''} (${aiSignalsCount} signal${aiSignalsCount === 1 ? '' : 's'}). Metadata can still be forged or copied, so inspect the evidence below.`
      : effectiveTool
        ? `Authoritative provenance or generator metadata matches ${effectiveTool} (${aiSignalsCount} signal${aiSignalsCount === 1 ? '' : 's'}). Metadata can still be forged or copied, so inspect the evidence below.`
        : `Authoritative AI provenance or generator metadata was found (${aiSignalsCount} signal${aiSignalsCount === 1 ? '' : 's'}).`;
  } else if (hasCameraMarkers && !disallowCameraVerdict) {
    verdict = 'camera_markers_found';
    if (hasVerifiedC2paCamera) {
      verdictLabel = 'Camera Markers Found (C2PA Verified)';
      confidence = 'high';
      summary =
        'A cryptographically verified C2PA Content Credentials chain from a trusted camera issuer was validated.';
    } else if (c2paStatus === 'present_unverified') {
      verdictLabel = 'Camera Markers Found (C2PA present, not verified)';
      confidence = 'low';
      summary =
        'No AI provenance markers found. This does not mean the file is not AI-generated (metadata is easily stripped or forged). Unverified camera metadata and a C2PA manifest were detected, but the signature chain could not be verified locally.';
    } else {
      verdictLabel = 'Camera Markers Found (unverified)';
      confidence = 'low';
      summary =
        'No AI provenance markers found. This does not mean the file is not AI-generated (metadata is easily stripped or forged). Camera/device metadata can be copied onto any file.';
    }
  } else {
    verdict = 'no_provenance_data';
    verdictLabel =
      c2paStatus === 'present_unverified'
        ? 'No AI provenance markers found (C2PA present, not verified)'
        : 'No AI provenance markers found';
    confidence = 'none';
    summary =
      uncorroboratedWeakSignals.length > 0
        ? `No AI provenance markers found. This does not mean the file is not AI-generated (metadata is easily stripped or forged). ${uncorroboratedWeakSignals.length} weak cue(s) lacked corroboration and were not counted.`
        : 'No AI provenance markers found. This does not mean the file is not AI-generated (metadata is easily stripped or forged)';
  }

  return {
    verdict,
    verdictLabel,
    confidence,
    score,
    scoreLabel: 'Metadata evidence score',
    scoreTooltip: METADATA_EVIDENCE_TOOLTIP,
    detectedTool: effectiveTool,
    detectedFamily: effectiveFamily,
    aiSignalsCount,
    humanSignalsCount,
    weakSignalsCount: uncorroboratedWeakSignals.length,
    c2paStatus,
    signals: normalizedSignals,
    summary,
    methodologyNote: METHODOLOGY_NOTE,
    checkedItems,
    notCheckedItems,
    failureReasons,
    analyzedScope,
  };
}

/**
 * Text stylometry is intentionally advisory/neutral and never emits AI markers on its own,
 * preventing ordinary prose mentioning AI topics from triggering false positives.
 */
export function scanTextForAiProse(_text: string): AiDetectionSignal[] {
  return [];
}

/**
 * Code stylometry is strictly informational (neutral, weight 0) and NEVER counts toward
 * an AI verdict. Coding style, comments, variable names, or formatting are never proof
 * of AI generation. Only explicit attribution markers are counted separately.
 */
export function scanCodeForAiStylometry(codeText: string): AiDetectionSignal[] {
  const signals: AiDetectionSignal[] = [];
  const lines = codeText.split(/\r?\n/);
  if (lines.length < 4) return signals;

  // Check leftover markdown code fences in pasted/uploaded code
  if (/^```[a-z0-9_-]*\s*$/m.test(codeText) && lines.length > 3) {
    signals.push({
      id: 'code-markdown-fence',
      label: 'Markdown code fence artifacts (informational)',
      direction: 'neutral',
      category: 'stylometry',
      strength: 'weak',
      weight: 0,
      requiresCorroboration: true,
      detail: 'Contains triple-backtick code fences sometimes pasted from documentation, notes, or chat outputs. Not scored.',
      source: 'Code Style Note',
    });
  }

  // Step-by-step numbered explanatory comments (e.g., "// 1. Initialize ...", "# Step 2:")
  const stepComments = codeText.match(/^\s*(?:\/\/|#|\/\*|\*)\s*(?:Step\s*\d+\s*:|\d+\.\s+[A-Z][a-z]{3,})/gm) ?? [];
  if (stepComments.length >= 3) {
    signals.push({
      id: 'code-step-comments',
      label: 'Tutorial-style numbered step comments (informational)',
      direction: 'neutral',
      category: 'stylometry',
      strength: 'weak',
      weight: 0,
      requiresCorroboration: true,
      detail: `Found ${stepComments.length} numbered/step comments. Common in tutorials, onboarding code, and generated snippets alike — not scored.`,
      source: 'Code Style Note',
    });
  }

  // Placeholder credentials/names
  const placeholders = codeText.match(/\b(?:YOUR_API_KEY|your_api_key_here|REPLACE_WITH_YOUR|sk-your-key|<your-[a-z-]+>)\b/gi) ?? [];
  if (placeholders.length >= 1) {
    signals.push({
      id: 'code-placeholder-tokens',
      label: 'Placeholder template tokens (informational)',
      direction: 'neutral',
      category: 'stylometry',
      strength: 'weak',
      weight: 0,
      requiresCorroboration: true,
      detail: `Detected ${placeholders.length} template placeholder token(s). Common in documentation examples and templates — not scored.`,
      source: 'Code Style Note',
    });
  }

  return signals;
}
