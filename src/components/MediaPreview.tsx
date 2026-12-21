import { Binary, FileText, Film, Image as ImageIcon, Music } from 'lucide-react';
import { useState } from 'react';
import type { InspectionResult } from '../types/metadata';

interface MediaPreviewProps {
  report: InspectionResult;
  objectUrl: string | null;
}

export function MediaPreview({ report, objectUrl }: MediaPreviewProps) {
  const [imageError, setImageError] = useState(false);
  const [videoError, setVideoError] = useState(false);

  const isSvg =
    report.file.mimeType === 'image/svg+xml' || report.file.detectedExtension === 'svg';
  const isNativeRaster = !isSvg && ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif', 'image/bmp'].includes(
    report.file.mimeType
  );
  const imageSrc = isSvg
    ? null
    : isNativeRaster
      ? objectUrl || report.thumbnailDataUrl
      : report.thumbnailDataUrl || report.assets?.embeddedThumbDataUrl || objectUrl;

  const keyFact =
    report.category === 'image'
      ? [
          report.image?.width && report.image?.height ? `${report.image.width} × ${report.image.height}` : null,
          report.image?.megapixels,
          report.image?.colorSpace,
        ]
          .filter(Boolean)
          .join(' · ')
      : report.category === 'video'
        ? [
            report.video?.resolution,
            report.video?.durationFormatted,
            report.video?.frameRateFormatted,
            report.video?.videoCodec,
          ]
            .filter(Boolean)
            .join(' · ')
        : report.category === 'audio'
          ? [
              report.audio?.durationFormatted,
              report.audio?.codec,
              report.audio?.bitrateFormatted,
              report.audio?.sampleRateFormatted,
            ]
              .filter(Boolean)
              .join(' · ')
          : report.category === 'document'
            ? [
                report.document?.docType.toUpperCase(),
                report.document?.pageCount ? `${report.document.pageCount} pages` : null,
                report.document?.slideCount ? `${report.document.slideCount} slides` : null,
                report.document?.sheetCount ? `${report.document.sheetCount} sheets` : null,
              ]
                .filter(Boolean)
                .join(' · ')
            : `Entropy ${report.structure.entropy} bits/byte`;

  return (
    <div className="overflow-hidden rounded-xl border border-[#E2E7EF] bg-white dark:border-[#1F2837] dark:bg-[#10151E]">
      <div className="relative flex min-h-[220px] w-full items-center justify-center bg-[#0F172A] sm:min-h-[280px]">
        {report.category === 'video' ? (
          objectUrl && !videoError ? (
            <video
              controls
              playsInline
              preload="metadata"
              poster={report.thumbnailDataUrl ?? undefined}
              src={objectUrl}
              onError={() => setVideoError(true)}
              className="max-h-[380px] w-full bg-black object-contain"
              aria-label={`Video preview for ${report.file.name}`}
            />
          ) : report.thumbnailDataUrl ? (
            <img
              src={report.thumbnailDataUrl}
              alt={`Poster frame for ${report.file.name}`}
              referrerPolicy="no-referrer"
              className="max-h-[380px] w-full object-contain"
            />
          ) : (
            <div className="flex flex-col items-center gap-2 p-8 text-center text-[#94A3B8]">
              <Film className="h-8 w-8" aria-hidden="true" />
              <p className="text-sm font-medium text-[#E2E8F0]">Preview unavailable for this codec</p>
              <p className="text-xs">Stream and container metadata was still extracted.</p>
            </div>
          )
        ) : report.category === 'audio' ? (
          <div className="flex w-full flex-col items-center gap-5 p-8">
            {report.assets?.coverArtDataUrl ? (
              <img
                src={report.assets.coverArtDataUrl}
                alt={`Cover art for ${report.file.name}`}
                referrerPolicy="no-referrer"
                className="h-36 w-36 rounded-lg object-cover shadow-md"
              />
            ) : (
              <div className="flex h-24 w-24 items-center justify-center rounded-xl bg-[#1E293B] text-[#60A5FA]">
                <Music className="h-10 w-10" aria-hidden="true" />
              </div>
            )}
            <div className="text-center">
              <p className="font-display text-sm font-semibold text-white">
                {report.audio?.title || report.file.name}
              </p>
              {(report.audio?.artist || report.audio?.album) && (
                <p className="mt-1 text-xs text-[#94A3B8]">
                  {[report.audio?.artist, report.audio?.album].filter(Boolean).join(' · ')}
                </p>
              )}
            </div>
            {objectUrl && (
              <audio
                controls
                preload="metadata"
                src={objectUrl}
                className="w-full max-w-md"
                aria-label={`Audio preview for ${report.file.name}`}
              />
            )}
          </div>
        ) : report.category === 'document' ? (
          <div className="flex flex-col items-center gap-3 p-10 text-center text-[#E2E8F0]">
            <div className="flex h-16 w-16 items-center justify-center rounded-xl bg-[#1E293B] text-[#60A5FA]">
              <FileText className="h-8 w-8" aria-hidden="true" />
            </div>
            <p className="font-display text-base font-semibold">
              {report.document?.title || report.file.name}
            </p>
            <p className="font-mono text-xs text-[#94A3B8]">
              {report.document?.docType.toUpperCase()} ·{' '}
              {report.document?.pdfVersion ? `v${report.document.pdfVersion}` : report.file.signatureLabel}
              {report.document?.encrypted ? ' · Encrypted' : ''}
            </p>
          </div>
        ) : report.category === 'generic' ? (
          <div className="flex flex-col items-center gap-3 p-10 text-center text-[#E2E8F0]">
            <div className="flex h-16 w-16 items-center justify-center rounded-xl bg-[#1E293B] text-[#94A3B8]">
              <Binary className="h-8 w-8" aria-hidden="true" />
            </div>
            <p className="font-display text-base font-semibold">Binary File Inspection</p>
            <p className="font-mono text-xs text-[#94A3B8]">{report.file.signatureLabel}</p>
          </div>
        ) : isSvg ? (
          <div className="flex flex-col items-center gap-3 p-10 text-center text-[#E2E8F0]">
            <div className="flex h-16 w-16 items-center justify-center rounded-xl bg-[#1E293B] text-[#60A5FA]">
              <FileText className="h-8 w-8" aria-hidden="true" />
            </div>
            <p className="font-display text-base font-semibold">SVG Vector Markup (not rendered)</p>
            <p className="max-w-sm text-xs text-[#94A3B8]">
              Inspected strictly as sanitized XML/code text to prevent script execution.
            </p>
          </div>
        ) : imageSrc && !imageError ? (
          <img
            src={imageSrc}
            alt={`Preview of ${report.file.name}`}
            referrerPolicy="no-referrer"
            onError={() => setImageError(true)}
            className="max-h-[380px] w-full object-contain"
          />
        ) : (
          <div className="flex flex-col items-center gap-2 p-8 text-center text-[#94A3B8]">
            <ImageIcon className="h-8 w-8" aria-hidden="true" />
            <p className="text-sm font-medium text-[#E2E8F0]">Browser preview unavailable</p>
            <p className="text-xs">ExifTool metadata extraction still succeeded.</p>
          </div>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#E2E7EF] px-5 py-3.5 text-xs dark:border-[#1F2837]">
        <span className="font-mono text-[#64748B] tabular dark:text-[#94A3B8]">
          {report.file.signatureLabel}
        </span>
        {keyFact && (
          <span className="font-mono text-[#475569] tabular dark:text-[#CBD5E1]">{keyFact}</span>
        )}
      </div>
    </div>
  );
}
