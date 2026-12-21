import type {
  AiDetectionLayers,
  AiDetectionReport,
  AudioForensicsReport,
  DocumentForensicsExtended,
  EvidenceFusionSummary,
  FinalVerdictState,
  FusionDomainSignal,
  IntegrityReport,
  LayerAProvenance,
  LayerBCryptoProvenance,
  LayerCContentAnalysis,
  MediaCategory,
  PixelAnalysisReport,
  VideoForensicsReport,
} from '../../src/types/metadata';
import type { C2paVerificationResult } from './c2paVerifier';
import type { ImageClassifierOutput, VideoClassifierOutput } from './onnxClassifier';

export const FINAL_VERDICT_LABELS: Record<FinalVerdictState, string> = {
  ai_verified_provenance: 'AI-generated (verified provenance)',
  likely_ai_classifier: 'Likely AI-generated (classifier, probabilistic)',
  ai_manipulated: 'AI-manipulated (supported evidence of AI editing or compositing)',
  human_origin_evidence: 'Human-origin evidence (verified capture provenance — does NOT rule out AI edits)',
  no_ai_evidence: 'No AI evidence found (this is NOT proof of authenticity)',
  inconclusive: 'Inconclusive',
  unsupported: 'Unsupported analysis (no validated local content detector for this modality)',
};

const DEFAULT_WATERMARK_NOT_CHECKED = {
  status: 'not_checked' as const,
  decoder: 'Adobe Trustmark (not checked)',
  payload: null,
  note: 'Invisible watermark decoding did not run for this file type or configuration. Note: proprietary watermarks such as Google SynthID (image/video/audio) do not have a public local decoder.',
};

export function buildLayerAProvenance(baseReport: AiDetectionReport): LayerAProvenance {
  const aiSignals = baseReport.signals.filter((s) => s.direction === 'ai' && !s.requiresCorroboration);
  const corroboratedAi = baseReport.aiSignalsCount > 0 ? baseReport.signals.filter((s) => s.direction === 'ai') : [];
  const infoMentions = baseReport.signals.filter(
    (s) => s.category === 'text_mention' || s.category === 'raw_bytes' || (s.category === 'stylometry' && s.weight === 0)
  );
  const hasAiMarkers = baseReport.aiSignalsCount > 0;
  const evidence = (corroboratedAi.length > 0 ? corroboratedAi : aiSignals).map(
    (s) => `${s.label} (${s.source})`
  );

  return {
    status: hasAiMarkers ? 'ai_markers_found' : 'none_found',
    label: hasAiMarkers ? 'AI markers found' : 'None found',
    evidence,
    informationalMentionsCount: infoMentions.length,
    note: hasAiMarkers
      ? `Authoritative provenance/generator metadata matched ${baseReport.aiSignalsCount} signal(s). Metadata can still be copied, edited, or forged.`
      : 'No AI provenance markers found in authoritative fields. This does not mean the file is not AI-generated (metadata is easily stripped or forged).',
  };
}

export function buildLayerBCryptoProvenance(
  c2pa: C2paVerificationResult | null | undefined,
  baseReport: AiDetectionReport
): LayerBCryptoProvenance {
  if (!c2pa || !c2pa.present) {
    if (baseReport.c2paStatus === 'present_unverified') {
      return {
        status: 'present_invalid_or_untrusted',
        label: 'present but invalid/untrusted',
        validationState: null,
        signatureValid: false,
        trustedIssuer: false,
        hashesMatch: false,
        claimGenerator: null,
        issuer: null,
        signingTime: null,
        isAiDeclared: false,
        isCameraDeclared: false,
        failureCodes: ['c2pa.unparsed_or_unverified'],
        trustListDate: null,
        onlineChecksEnabled: Boolean(c2pa?.onlineChecksEnabled),
        note: 'C2PA-like tags were spotted in metadata, but cryptographic verification against the C2PA trust list could not confirm a valid signature chain.',
      };
    }
    return {
      status: 'absent',
      label: 'absent',
      validationState: null,
      signatureValid: false,
      trustedIssuer: false,
      hashesMatch: false,
      claimGenerator: null,
      issuer: null,
      signingTime: null,
      isAiDeclared: false,
      isCameraDeclared: false,
      failureCodes: [],
      trustListDate: c2pa?.trustListDate ?? null,
      onlineChecksEnabled: Boolean(c2pa?.onlineChecksEnabled),
      note: 'No C2PA / Content Credentials manifest present. Absence does not indicate origin.',
    };
  }

  return {
    status: c2pa.cryptoStatus,
    label:
      c2pa.cryptoStatus === 'verified'
        ? 'verified'
        : c2pa.cryptoStatus === 'present_invalid_or_untrusted'
          ? 'present but invalid/untrusted'
          : 'absent',
    validationState: c2pa.validationState,
    signatureValid: c2pa.signatureValid,
    trustedIssuer: c2pa.trustedIssuer,
    hashesMatch: c2pa.hashesMatch,
    claimGenerator: c2pa.claimGenerator,
    issuer: c2pa.issuer,
    signingTime: c2pa.signingTime,
    isAiDeclared: c2pa.isAiDeclared,
    isCameraDeclared: c2pa.isCameraDeclared,
    failureCodes: c2pa.failureCodes,
    trustListDate: c2pa.trustListDate,
    onlineChecksEnabled: Boolean(c2pa.onlineChecksEnabled),
    note: c2pa.note,
  };
}

export function buildLayerCFromImageClassifier(
  classifier: ImageClassifierOutput | null | undefined
): LayerCContentAnalysis {
  if (!classifier) {
    return {
      kind: 'unavailable',
      status: 'unavailable',
      label: 'Content classifier disabled or unavailable',
      modelName: null,
      modelVersion: null,
      modelSha256: null,
      modelLicense: null,
      samplingMode: null,
      rawProbability: null,
      calibratedProbability: null,
      temperature: null,
      calibrationMethod: null,
      uncertainBand: [0.35, 0.65],
      band: null,
      advisoryOnly: true,
      advisoryReason: 'No local image classifier result was run.',
      watermark: DEFAULT_WATERMARK_NOT_CHECKED,
      evalSummary: null,
      limits: [
        'Content classification was not executed for this inspection.',
        'Proprietary invisible watermarks (e.g., SynthID) cannot be decoded locally.',
      ],
      note: 'Content classifier did not run for this inspection.',
    };
  }

  let label = 'Classifier unavailable';
  if (classifier.status === 'ok' && classifier.calibratedProbability !== null && classifier.band) {
    const pct = (classifier.calibratedProbability * 100).toFixed(1);
    if (classifier.band === 'likely_ai') {
      label = classifier.advisoryOnly
        ? `Elevated AI-pattern score (${pct}%, advisory only)`
        : `Likely AI-generated patterns (${pct}%, probabilistic)`;
    } else if (classifier.band === 'inconclusive') {
      label = `Inconclusive — uncertain band (${pct}%)`;
    } else {
      label = `No strong AI-pattern evidence (${pct}%)`;
    }
  } else if (classifier.status === 'checksum_mismatch') {
    label = 'Classifier blocked (SHA-256 checksum mismatch)';
  }

  return {
    kind: 'image_classifier',
    status: classifier.status === 'ok' && classifier.band === 'inconclusive' ? 'inconclusive' : classifier.status,
    label,
    modelName: classifier.modelName,
    modelVersion: classifier.modelVersion,
    modelSha256: classifier.modelSha256,
    modelLicense: classifier.modelLicense,
    samplingMode: classifier.samplingMode,
    rawProbability: classifier.rawProbability,
    calibratedProbability: classifier.calibratedProbability,
    temperature: classifier.temperature,
    calibrationMethod: classifier.calibrationMethod,
    uncertainBand: classifier.uncertainBand,
    band: classifier.band,
    advisoryOnly: classifier.advisoryOnly,
    advisoryReason: classifier.advisoryReason,
    tiles: classifier.tileResults.map((t) => ({
      label: t.label,
      x: t.x,
      y: t.y,
      width: t.width,
      height: t.height,
      rawProbability: t.rawProbability,
      calibratedProbability: t.calibratedProbability,
      band: t.band,
    })),
    watermark: classifier.watermark,
    evalSummary: classifier.evalSummary,
    limits: classifier.limits,
    note: classifier.note,
  };
}

export function buildLayerCFromVideoClassifier(
  videoCls: VideoClassifierOutput | null | undefined
): LayerCContentAnalysis {
  if (!videoCls || videoCls.status !== 'ok' || videoCls.frames.length === 0) {
    return {
      kind: 'video_frames',
      status: videoCls?.status ?? 'unavailable',
      label: videoCls?.note ? 'Video frame analysis unavailable' : 'Video frame classifier not run',
      modelName: videoCls?.modelName ?? null,
      modelVersion: videoCls?.modelVersion ?? null,
      modelSha256: videoCls?.modelSha256 ?? null,
      modelLicense: 'MIT',
      samplingMode: null,
      rawProbability: null,
      calibratedProbability: null,
      temperature: null,
      calibrationMethod: null,
      uncertainBand: videoCls?.uncertainBand ?? [0.35, 0.65],
      band: null,
      advisoryOnly: videoCls?.advisoryOnly ?? true,
      advisoryReason: videoCls?.advisoryReason ?? null,
      videoFrames: videoCls?.frames ?? [],
      videoStats: videoCls?.stats,
      watermark: DEFAULT_WATERMARK_NOT_CHECKED,
      evalSummary: null,
      limits: videoCls?.limits ?? [
        'Video frame sampling uses an image classifier on individual frames; compression strongly reduces reliability.',
      ],
      note: videoCls?.note ?? 'Video frame classifier did not run.',
    };
  }

  const { stats } = videoCls;
  const band: LayerCContentAnalysis['band'] =
    stats.likelyAiFrames > 0 && stats.noEvidenceFrames === 0
      ? 'likely_ai'
      : stats.noEvidenceFrames === videoCls.frames.length
        ? 'no_ai_evidence'
        : 'inconclusive';

  return {
    kind: 'video_frames',
    status: band === 'inconclusive' ? 'inconclusive' : 'ok',
    label: `${videoCls.framesAnalyzed} frames sampled (min ${((stats.minProb ?? 0) * 100).toFixed(0)}% · med ${((stats.medianProb ?? 0) * 100).toFixed(0)}% · max ${((stats.maxProb ?? 0) * 100).toFixed(0)}%)`,
    modelName: videoCls.modelName,
    modelVersion: videoCls.modelVersion,
    modelSha256: videoCls.modelSha256,
    modelLicense: 'MIT',
    samplingMode: null,
    rawProbability: null,
    calibratedProbability: null, // Intentionally null for video: never collapse to a single magic number
    temperature: null,
    calibrationMethod: null,
    uncertainBand: videoCls.uncertainBand,
    band,
    advisoryOnly: videoCls.advisoryOnly,
    advisoryReason: videoCls.advisoryReason,
    videoFrames: videoCls.frames,
    videoStats: stats,
    watermark: DEFAULT_WATERMARK_NOT_CHECKED,
    evalSummary: null,
    limits: videoCls.limits,
    note: videoCls.note,
  };
}

export function buildLayerCForUnsupportedCategory(category: MediaCategory): LayerCContentAnalysis {
  if (category === 'audio') {
    return {
      kind: 'audio_unsupported',
      status: 'unsupported',
      label: 'Audio content analysis not supported (no synthetic speech/deepfake model bundled)',
      modelName: null,
      modelVersion: null,
      modelSha256: null,
      modelLicense: null,
      samplingMode: null,
      rawProbability: null,
      calibratedProbability: null,
      temperature: null,
      calibrationMethod: null,
      uncertainBand: null,
      band: null,
      advisoryOnly: true,
      advisoryReason: null,
      watermark: DEFAULT_WATERMARK_NOT_CHECKED,
      evalSummary: null,
      limits: [
        'Multi-segment spectral and codec forensics are performed locally, but no validated pretrained local neural detector for synthetic speech, voice cloning, or AI music is bundled.',
        'Proprietary audio watermarks (e.g., SynthID) cannot be decoded locally.',
      ],
      note: 'Audio neural deepfake detection is unsupported locally; spectral forensics and provenance/tag checks only.',
    };
  }
  return {
    kind: 'text_unsupported',
    status: 'unsupported',
    label: 'AI text/code detection not performed',
    modelName: null,
    modelVersion: null,
    modelSha256: null,
    modelLicense: null,
    samplingMode: null,
    rawProbability: null,
    calibratedProbability: null,
    temperature: null,
    calibrationMethod: null,
    uncertainBand: null,
    band: null,
    advisoryOnly: true,
    advisoryReason: null,
    watermark: {
      status: 'not_checked',
      decoder: 'Not applicable',
      payload: null,
      note: 'Image/audio invisible watermarks do not apply to plain text or source code.',
    },
    evalSummary: null,
    limits: [
      'Statistical AI text/source-code detection is intentionally NOT performed because text detectors are unreliable and biased.',
      'For documents, embedded images are extracted and scanned individually when present.',
    ],
    note: 'Statistical AI text detection is not performed (unreliable and biased). Explicit attribution markers, metadata headers, and embedded media are checked.',
  };
}

export function buildLayeredVerdict(params: {
  category: MediaCategory;
  baseReport: AiDetectionReport;
  c2paVerification?: C2paVerificationResult | null;
  imageClassifier?: ImageClassifierOutput | null;
  videoClassifier?: VideoClassifierOutput | null;
  pixelAnalysis?: PixelAnalysisReport | null;
  integrityReport?: IntegrityReport | null;
  videoForensics?: VideoForensicsReport | null;
  audioForensics?: AudioForensicsReport | null;
  documentForensics?: DocumentForensicsExtended | null;
}): AiDetectionLayers {
  const {
    category,
    baseReport,
    c2paVerification,
    imageClassifier,
    videoClassifier,
    pixelAnalysis,
    integrityReport,
    videoForensics,
    audioForensics,
    documentForensics,
  } = params;

  const provenance = buildLayerAProvenance(baseReport);
  const cryptoProvenance = buildLayerBCryptoProvenance(c2paVerification, baseReport);
  const contentAnalysis =
    category === 'image'
      ? buildLayerCFromImageClassifier(imageClassifier)
      : category === 'video'
        ? buildLayerCFromVideoClassifier(videoClassifier)
        : buildLayerCForUnsupportedCategory(category);

  const conflictDetails: string[] = [];
  const hasUnverifiedCamera =
    baseReport.humanSignalsCount > 0 && !(cryptoProvenance.status === 'verified' && cryptoProvenance.isCameraDeclared);
  const isAiEditDeclared = Boolean(c2paVerification?.cryptoStatus === 'verified' && c2paVerification.isAiEditDeclared);

  // Embedded document images with verified AI or strong classifier hits
  const docEmbeddedAiVerified =
    documentForensics?.embeddedImages.filter((im) => im.c2paStatus === 'verified' && im.c2paIsAiDeclared) ?? [];
  const docEmbeddedAiClassifier =
    documentForensics?.embeddedImages.filter(
      (im) => im.classifierStatus === 'ok' && im.band === 'likely_ai' && !contentAnalysis.advisoryOnly
    ) ?? [];
  const docEmbeddedWatermark =
    documentForensics?.embeddedImages.filter((im) => im.watermarkStatus === 'detected') ?? [];

  if (provenance.status === 'ai_markers_found' && hasUnverifiedCamera) {
    conflictDetails.push(
      'Layer A (Provenance metadata): AI generator/provenance markers found, while unverified camera EXIF/device tags are also present.'
    );
  }
  if (provenance.status === 'ai_markers_found' && cryptoProvenance.status === 'present_invalid_or_untrusted') {
    conflictDetails.push(
      `Layer A vs Layer B: Metadata contains AI markers, while the C2PA manifest is ${cryptoProvenance.label} (${cryptoProvenance.failureCodes.join(', ') || 'untrusted signer'}).`
    );
  }
  if (
    cryptoProvenance.status === 'verified' &&
    cryptoProvenance.isAiDeclared &&
    !isAiEditDeclared &&
    contentAnalysis.band === 'no_ai_evidence'
  ) {
    conflictDetails.push(
      'Layer B vs Layer C: Verified C2PA provenance declares AI generation, while the visual classifier found no strong AI-pattern evidence (possible false negative, heavy post-processing, or hybrid edit).'
    );
  }
  if (
    provenance.status === 'ai_markers_found' &&
    cryptoProvenance.status !== 'verified' &&
    contentAnalysis.band === 'no_ai_evidence'
  ) {
    conflictDetails.push(
      'Layer A vs Layer C: Metadata contains AI markers, while the visual classifier found no strong AI-pattern evidence (could be forged/injected tags, heavy re-encoding, or a classifier miss).'
    );
  }
  if (
    cryptoProvenance.status === 'verified' &&
    cryptoProvenance.isCameraDeclared &&
    (provenance.status === 'ai_markers_found' || contentAnalysis.band === 'likely_ai')
  ) {
    conflictDetails.push(
      'Layer B (verified C2PA camera claim) conflicts with AI markers or elevated classifier score (possible AI edit on a captured photo, or classifier false positive).'
    );
  }
  if (
    provenance.status === 'none_found' &&
    cryptoProvenance.status !== 'verified' &&
    hasUnverifiedCamera &&
    contentAnalysis.band === 'likely_ai'
  ) {
    conflictDetails.push(
      'Layer A (unverified camera EXIF) vs Layer C (classifier flagged AI-like visual patterns). Camera EXIF can be copied or forged, and classifiers can produce false positives.'
    );
  }
  if (
    contentAnalysis.kind === 'video_frames' &&
    contentAnalysis.videoStats &&
    contentAnalysis.videoStats.likelyAiFrames > 0 &&
    contentAnalysis.videoStats.noEvidenceFrames > 0
  ) {
    conflictDetails.push(
      `Layer C (video frames disagree): ${contentAnalysis.videoStats.likelyAiFrames} frame(s) exceeded threshold while ${contentAnalysis.videoStats.noEvidenceFrames} frame(s) showed no strong AI-pattern evidence.`
    );
  } else if (category === 'video' && videoForensics?.coverage?.sceneDisagreementDetected) {
    conflictDetails.push(
      `Layer C (video scenes disagree): distinct scenes show opposing visual classifier signals (${videoForensics.coverage.distinctScenes} scenes analyzed).`
    );
  }

  const hasConflict = conflictDetails.length > 0;

  let finalVerdict: FinalVerdictState;
  let confidence: AiDetectionLayers['confidence'];
  let evidenceStrength: EvidenceFusionSummary['evidenceStrength'] = 'none';
  let provenanceStatus: EvidenceFusionSummary['provenanceStatus'] = 'absent';
  const evidence: string[] = [];

  if (cryptoProvenance.status === 'verified' && isAiEditDeclared) {
    provenanceStatus = 'verified_ai_edit';
  } else if (cryptoProvenance.status === 'verified' && cryptoProvenance.isAiDeclared) {
    provenanceStatus = 'verified_ai';
  } else if (cryptoProvenance.status === 'verified' && cryptoProvenance.isCameraDeclared) {
    provenanceStatus = 'verified_camera';
  } else if (cryptoProvenance.status === 'present_invalid_or_untrusted') {
    provenanceStatus = 'invalid_or_untrusted';
  } else if (provenance.status === 'ai_markers_found') {
    provenanceStatus = 'unverified_ai_markers';
  }

  const watermarkDetected = contentAnalysis.watermark.status === 'detected';
  const classifierStrongAi =
    !contentAnalysis.advisoryOnly &&
    contentAnalysis.band === 'likely_ai' &&
    (contentAnalysis.kind === 'image_classifier' ||
      (contentAnalysis.kind === 'video_frames' &&
        Boolean(contentAnalysis.videoStats && contentAnalysis.videoStats.likelyAiFrames > 0)));
  const classifierAdvisoryAi = contentAnalysis.advisoryOnly && contentAnalysis.band === 'likely_ai';
  const classifierUncertain = contentAnalysis.band === 'inconclusive';

  // Universal 7-state verdict priority (conservative, cryptographic > multi-signal > probabilistic > inconclusive/unsupported)
  if (cryptoProvenance.status === 'verified' && isAiEditDeclared) {
    finalVerdict = 'ai_manipulated';
    confidence = 'high';
    evidenceStrength = 'cryptographic';
    evidence.push(
      `Layer B (C2PA verified composite/edit): ${cryptoProvenance.claimGenerator ?? 'AI edit manifest'} signed by ${cryptoProvenance.issuer ?? 'trusted issuer'}`
    );
    if (provenance.evidence.length > 0) evidence.push(...provenance.evidence.map((e) => `Layer A: ${e}`));
    if (contentAnalysis.calibratedProbability !== null) {
      evidence.push(`Layer C: classifier ${(contentAnalysis.calibratedProbability * 100).toFixed(1)}% (${contentAnalysis.advisoryOnly ? 'advisory' : contentAnalysis.band})`);
    }
  } else if (cryptoProvenance.status === 'verified' && cryptoProvenance.isAiDeclared) {
    finalVerdict = 'ai_verified_provenance';
    confidence = 'high';
    evidenceStrength = 'cryptographic';
    evidence.push(
      `Layer B (C2PA verified): ${cryptoProvenance.claimGenerator ?? 'AI manifest'} signed by ${cryptoProvenance.issuer ?? 'trusted issuer'}`
    );
    if (provenance.evidence.length > 0) evidence.push(...provenance.evidence.map((e) => `Layer A: ${e}`));
    if (contentAnalysis.calibratedProbability !== null) {
      evidence.push(`Layer C: classifier ${(contentAnalysis.calibratedProbability * 100).toFixed(1)}% (${contentAnalysis.advisoryOnly ? 'advisory' : contentAnalysis.band})`);
    }
  } else if (hasConflict) {
    finalVerdict = 'inconclusive';
    confidence = 'low';
    evidenceStrength = 'weak';
    evidence.push(...conflictDetails);
  } else if (docEmbeddedAiVerified.length > 0) {
    finalVerdict = 'ai_manipulated';
    confidence = 'high';
    evidenceStrength = 'cryptographic';
    evidence.push(
      `Document embedded media: ${docEmbeddedAiVerified.length} embedded image(s) carry a verified C2PA AI manifest (${docEmbeddedAiVerified.map((d) => d.entryName).slice(0, 3).join(', ')}).`
    );
  } else if (watermarkDetected) {
    finalVerdict = 'likely_ai_classifier';
    confidence = 'high';
    evidenceStrength = 'multi_signal';
    evidence.push(`Layer C (Watermark): ${contentAnalysis.watermark.decoder} detected payload`);
    if (provenance.evidence.length > 0) evidence.push(...provenance.evidence.map((e) => `Layer A: ${e}`));
  } else if (classifierStrongAi) {
    finalVerdict = 'likely_ai_classifier';
    confidence = 'medium';
    evidenceStrength = provenance.status === 'ai_markers_found' ? 'multi_signal' : 'probabilistic';
    if (contentAnalysis.calibratedProbability !== null) {
      evidence.push(
        `Layer C (${contentAnalysis.modelName ?? 'classifier'}): calibrated probability ${(contentAnalysis.calibratedProbability * 100).toFixed(1)}%`
      );
    } else if (contentAnalysis.videoStats) {
      evidence.push(
        `Layer C (video frames): ${contentAnalysis.videoStats.likelyAiFrames}/${contentAnalysis.videoFrames?.length ?? 0} sampled frame(s) above threshold`
      );
    }
    if (provenance.evidence.length > 0) evidence.push(...provenance.evidence.map((e) => `Layer A: ${e}`));
  } else if (docEmbeddedAiClassifier.length > 0 || docEmbeddedWatermark.length > 0) {
    finalVerdict = 'inconclusive';
    confidence = 'low';
    evidenceStrength = 'probabilistic';
    if (docEmbeddedWatermark.length > 0) {
      evidence.push(`Embedded image watermark detected in ${docEmbeddedWatermark.map((d) => d.entryName).slice(0, 3).join(', ')}.`);
    }
    if (docEmbeddedAiClassifier.length > 0) {
      evidence.push(`Embedded image classifier flagged ${docEmbeddedAiClassifier.length} image(s) for review.`);
    }
  } else if (
    provenance.status === 'ai_markers_found' ||
    cryptoProvenance.status === 'present_invalid_or_untrusted' ||
    classifierUncertain ||
    classifierAdvisoryAi
  ) {
    finalVerdict = 'inconclusive';
    confidence = provenance.status === 'ai_markers_found' ? 'medium' : 'low';
    evidenceStrength = provenance.status === 'ai_markers_found' ? 'weak' : 'probabilistic';
    if (provenance.status === 'ai_markers_found') {
      evidence.push(...provenance.evidence.map((e) => `Layer A (unverified metadata): ${e}`));
    }
    if (cryptoProvenance.status === 'present_invalid_or_untrusted') {
      evidence.push(`Layer B (C2PA ${cryptoProvenance.label}): ${cryptoProvenance.note}`);
    }
    if (classifierAdvisoryAi) {
      evidence.push(`Layer C (advisory only — limited or >5% FPR evaluation): ${contentAnalysis.label}`);
    } else if (classifierUncertain) {
      evidence.push(`Layer C (uncertain band): ${contentAnalysis.label}`);
    }
  } else if (cryptoProvenance.status === 'verified' && cryptoProvenance.isCameraDeclared) {
    finalVerdict = 'human_origin_evidence';
    confidence = 'medium';
    evidenceStrength = 'cryptographic';
    evidence.push(
      `Layer B (C2PA verified camera capture): ${cryptoProvenance.claimGenerator ?? 'camera manifest'} signed by ${cryptoProvenance.issuer ?? 'trusted issuer'}.`
    );
    evidence.push('Note: verified capture provenance does NOT rule out subsequent unrecorded edits or re-photography.');
  } else if (
    category === 'audio' ||
    category === 'code' ||
    category === 'binary' ||
    category === 'archive' ||
    (category === 'document' && (!documentForensics || documentForensics.embeddedImagesScanned === 0))
  ) {
    finalVerdict = 'unsupported';
    confidence = 'none';
    evidenceStrength = 'none';
    evidence.push(`Layer A: no authoritative AI provenance markers found.`);
    evidence.push(`Layer B: C2PA ${cryptoProvenance.label}.`);
    evidence.push(`Layer C: ${contentAnalysis.label}.`);
  } else {
    finalVerdict = 'no_ai_evidence';
    confidence = 'none';
    evidenceStrength = 'none';
    evidence.push('Layer A: no authoritative AI provenance markers found.');
    evidence.push(`Layer B: C2PA ${cryptoProvenance.label}.`);
    if (contentAnalysis.status === 'ok' && contentAnalysis.calibratedProbability !== null) {
      evidence.push(
        `Layer C: calibrated classifier score ${(contentAnalysis.calibratedProbability * 100).toFixed(1)}% (below uncertain band).`
      );
    } else {
      evidence.push(`Layer C: ${contentAnalysis.label}.`);
    }
  }

  // Independent 7-domain evidence matrix (never blindly averaged)
  const domains: FusionDomainSignal[] = [
    {
      domain: 'metadata',
      label: 'Authoritative Metadata',
      status: provenance.status === 'ai_markers_found' ? 'ai_support' : hasUnverifiedCamera ? 'human_support' : 'neutral',
      strength: provenance.status === 'ai_markers_found' ? 'moderate' : hasUnverifiedCamera ? 'weak' : 'none',
      summary: provenance.status === 'ai_markers_found' ? `${baseReport.aiSignalsCount} AI marker(s)` : hasUnverifiedCamera ? 'Unverified camera tags' : 'None found',
      detail: provenance.note,
    },
    {
      domain: 'crypto_provenance',
      label: 'Cryptographic Provenance (C2PA)',
      status:
        cryptoProvenance.status === 'verified' && isAiEditDeclared
          ? 'ai_edit_support'
          : cryptoProvenance.status === 'verified' && cryptoProvenance.isAiDeclared
            ? 'ai_support'
            : cryptoProvenance.status === 'verified' && cryptoProvenance.isCameraDeclared
              ? 'human_support'
              : cryptoProvenance.status === 'present_invalid_or_untrusted'
                ? 'anomaly'
                : 'neutral',
      strength: cryptoProvenance.status === 'verified' ? 'strong' : cryptoProvenance.status === 'present_invalid_or_untrusted' ? 'weak' : 'none',
      summary:
        cryptoProvenance.status === 'verified'
          ? isAiEditDeclared
            ? 'Verified AI composite/edit'
            : cryptoProvenance.isAiDeclared
              ? 'Verified AI creation'
              : cryptoProvenance.isCameraDeclared
                ? 'Verified camera signer'
                : 'Verified manifest'
          : cryptoProvenance.label,
      detail: cryptoProvenance.note,
    },
    {
      domain: 'watermark',
      label: 'Invisible Watermark',
      status:
        contentAnalysis.watermark.status === 'detected'
          ? 'ai_support'
          : contentAnalysis.watermark.status === 'not_detected'
            ? 'neutral'
            : 'unavailable',
      strength: contentAnalysis.watermark.status === 'detected' ? 'strong' : 'none',
      summary:
        contentAnalysis.watermark.status === 'detected'
          ? 'Payload detected'
          : contentAnalysis.watermark.status === 'not_detected'
            ? 'Not detected'
            : 'Not checked',
      detail: contentAnalysis.watermark.note,
    },
    {
      domain: 'neural_classifier',
      label: 'Neural Content Classifier',
      status:
        contentAnalysis.status === 'unsupported'
          ? 'unsupported'
          : contentAnalysis.band === 'likely_ai'
            ? 'ai_support'
            : contentAnalysis.band === 'inconclusive' || contentAnalysis.status === 'unavailable' || contentAnalysis.status === 'error'
              ? contentAnalysis.status === 'unavailable' || contentAnalysis.status === 'error'
                ? 'unavailable'
                : 'neutral'
              : contentAnalysis.status === 'ok'
                ? 'neutral'
                : 'unavailable',
      strength:
        contentAnalysis.status === 'ok' && contentAnalysis.band === 'likely_ai'
          ? contentAnalysis.advisoryOnly
            ? 'weak'
            : 'moderate'
          : 'none',
      summary: contentAnalysis.label,
      detail: contentAnalysis.note,
    },
    {
      domain: 'structural_forensics',
      label: 'Signal & Structural Forensics',
      status:
        (pixelAnalysis?.score !== null && pixelAnalysis?.score !== undefined && pixelAnalysis.score >= 55) ||
        (audioForensics?.acousticSummary.maxSpliceDiscontinuity !== null &&
          audioForensics?.acousticSummary.maxSpliceDiscontinuity !== undefined &&
          audioForensics.acousticSummary.maxSpliceDiscontinuity > 1200)
          ? 'anomaly'
          : pixelAnalysis?.status === 'ok' || audioForensics?.status === 'ok' || (documentForensics?.embeddedImagesScanned ?? 0) > 0
            ? 'neutral'
            : 'unavailable',
      strength:
        pixelAnalysis?.score !== null && pixelAnalysis?.score !== undefined && pixelAnalysis.score >= 55
          ? 'weak'
          : 'none',
      summary:
        pixelAnalysis?.status === 'ok'
          ? `Editing/compression index ${pixelAnalysis.score ?? '—'}/100`
          : audioForensics?.status === 'ok'
            ? `${audioForensics.segmentsAnalyzed} audio segments (${audioForensics.acousticSummary.profile.replace('_', '-')})`
            : documentForensics
              ? `${documentForensics.embeddedImagesScanned}/${documentForensics.embeddedImagesFound} embedded image(s) scanned`
              : 'Not applicable',
      detail:
        pixelAnalysis?.note ??
        audioForensics?.note ??
        documentForensics?.note ??
        'Editing and compression anomalies never prove AI generation on their own.',
    },
    {
      domain: 'file_integrity',
      label: 'Container & File Integrity',
      status:
        integrityReport && integrityReport.score < 60
          ? 'anomaly'
          : integrityReport
            ? 'neutral'
            : 'unavailable',
      strength: integrityReport && integrityReport.score < 60 ? 'weak' : 'none',
      summary: integrityReport ? `${integrityReport.score}/100 (${integrityReport.grade})` : 'Not run',
      detail: integrityReport?.methodologyNote ?? 'Structural container checks assess trailing bytes and consistency, not origin.',
    },
    {
      domain: 'temporal_consistency',
      label: 'Temporal & A/V Consistency',
      status:
        category !== 'video'
          ? 'unsupported'
          : videoForensics?.status === 'ok'
            ? videoForensics.avSync.status === 'drift_detected' ||
              videoForensics.temporalConsistency.assessment === 'variable'
              ? 'anomaly'
              : 'neutral'
            : 'unavailable',
      strength:
        category === 'video' &&
        (videoForensics?.avSync.status === 'drift_detected' ||
          videoForensics?.temporalConsistency.assessment === 'variable')
          ? 'weak'
          : 'none',
      summary:
        category !== 'video'
          ? 'Video only'
          : videoForensics?.status === 'ok'
            ? `${videoForensics.framesAnalyzed} frames · ${videoForensics.sceneChangesDetected} scene cut(s) · A/V ${videoForensics.avSync.status}`
            : 'Unavailable',
      detail:
        category === 'video'
          ? videoForensics?.temporalConsistency.note ?? 'Adaptive frame sampling not executed.'
          : 'Temporal consistency analysis applies to multi-frame video files.',
    },
  ];

  const evidenceFusion: EvidenceFusionSummary = {
    modelProbability: contentAnalysis.calibratedProbability,
    calibratedConfidence: confidence,
    evidenceStrength,
    provenanceStatus,
    verdict: finalVerdict,
    disagreements: conflictDetails,
    domains,
    note: 'Independent signals are preserved per domain and never blindly averaged. Cryptographic provenance and validated content classifiers are evaluated separately from editing/compression indicators.',
  };

  const limitsNote = [
    'No automated system can prove a file’s origin or authenticity.',
    'Stripped metadata, recompression, resizing, and screenshots reduce accuracy; new generators may not be recognized.',
    'Unverified metadata can be copied or forged, and classifiers can make errors in both directions.',
    contentAnalysis.advisoryOnly && contentAnalysis.advisoryReason
      ? contentAnalysis.advisoryReason
      : null,
  ]
    .filter(Boolean)
    .join(' ');

  const hasMetadataVsOtherConflict =
    (provenance.status === 'ai_markers_found' && hasUnverifiedCamera) ||
    (provenance.status === 'ai_markers_found' && cryptoProvenance.status === 'present_invalid_or_untrusted') ||
    (cryptoProvenance.status === 'verified' && cryptoProvenance.isCameraDeclared && provenance.status === 'ai_markers_found');

  const finalVerdictLabel =
    finalVerdict === 'inconclusive' && provenance.status === 'ai_markers_found'
      ? hasMetadataVsOtherConflict
        ? baseReport.detectedTool
          ? `AI markers found (self-declared, unverified) — ${baseReport.detectedTool} (conflicting signals)`
          : 'AI markers found (self-declared, unverified) — conflicting signals'
        : baseReport.detectedTool
          ? `AI markers found (self-declared, unverified) — ${baseReport.detectedTool}`
          : 'AI markers found (self-declared, unverified)'
      : FINAL_VERDICT_LABELS[finalVerdict];

  return {
    finalVerdict,
    finalVerdictLabel,
    confidence,
    hasConflict,
    conflictLabel: hasConflict ? 'Conflicting signals' : null,
    conflictDetails,
    evidence,
    limitsNote,
    provenance,
    cryptoProvenance,
    contentAnalysis,
    evidenceFusion,
  };
}
