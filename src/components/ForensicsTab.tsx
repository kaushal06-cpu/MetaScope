import { AlertTriangle, CheckCircle2, HelpCircle, Info, ShieldAlert } from 'lucide-react';
import type {
  ColorChannelStats,
  DataOriginKind,
  ForensicsReport,
  PngForensicsData,
} from '../types/metadata';

interface ForensicsTabProps {
  forensics?: ForensicsReport | null;
  hideSensitive: boolean;
}

const REDACTED = '[Redacted for privacy]';

function OriginLabel({ kind }: { kind: DataOriginKind }) {
  const text =
    kind === 'stored'
      ? 'Stored in file'
      : kind === 'statistical'
        ? 'Statistical'
        : 'Derived';
  const color =
    kind === 'stored'
      ? 'text-[#64748B] dark:text-[#94A3B8]'
      : kind === 'statistical'
        ? 'text-indigo-700 dark:text-indigo-300'
        : 'text-[#1D4ED8] dark:text-[#60A5FA]';
  return (
    <span className={`font-mono text-[10px] font-medium uppercase tracking-wider ${color}`}>
      {text}
    </span>
  );
}

function SvgHistogram({ channel }: { channel: ColorChannelStats }) {
  const maxVal = Math.max(1, ...channel.histogram);
  const strokeMap: Record<ColorChannelStats['channel'], string> = {
    R: '#DC2626',
    G: '#16A34A',
    B: '#2563EB',
    A: '#64748B',
  };
  const fillMap: Record<ColorChannelStats['channel'], string> = {
    R: 'rgba(220,38,38,0.16)',
    G: 'rgba(22,163,74,0.16)',
    B: 'rgba(37,99,235,0.16)',
    A: 'rgba(100,116,139,0.18)',
  };

  const w = 256;
  const h = 76;
  const coords = channel.histogram.map((v, i) => {
    const y = h - (v / maxVal) * (h - 4);
    return `${i},${y.toFixed(1)}`;
  });
  const areaPoints = `0,${h} ${coords.join(' ')} 255,${h}`;

  return (
    <div className="rounded-lg border border-[#E2E7EF] bg-[#F8FAFC] p-3 dark:border-[#1F2837] dark:bg-[#0D121A]">
      <div className="mb-1.5 flex items-center justify-between text-xs">
        <span className="font-mono font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
          Channel {channel.channel}
        </span>
        <span className="font-mono text-[11px] text-[#64748B] tabular dark:text-[#94A3B8]">
          μ {channel.mean.toFixed(2)} · σ {channel.stdDev.toFixed(2)} · H {channel.entropy.toFixed(3)}
        </span>
      </div>
      <svg
        viewBox={`0 0 ${w} ${h}`}
        className="h-[72px] w-full overflow-visible"
        role="img"
        aria-label={`${channel.channel} channel intensity histogram`}
        preserveAspectRatio="none"
      >
        <polygon points={areaPoints} fill={fillMap[channel.channel]} />
        <polyline
          points={coords.join(' ')}
          fill="none"
          stroke={strokeMap[channel.channel]}
          strokeWidth="1.25"
        />
      </svg>
      <div className="mt-1 flex justify-between font-mono text-[10px] text-[#94A3B8] tabular">
        <span>0 (min {channel.min})</span>
        <span>128</span>
        <span>255 (max {channel.max})</span>
      </div>
    </div>
  );
}

function EntropyBar({
  label,
  value,
  max = 8,
  origin = 'statistical',
}: {
  label: string;
  value: number | null | undefined;
  max?: number;
  origin?: DataOriginKind;
}) {
  if (value === null || value === undefined || !Number.isFinite(value)) return null;
  const pct = Math.max(0, Math.min(100, (value / max) * 100));
  const barColor =
    value >= 7.8
      ? 'bg-amber-600 dark:bg-amber-500'
      : value >= 6.5
        ? 'bg-[#1D4ED8] dark:bg-[#3B82F6]'
        : 'bg-emerald-600 dark:bg-emerald-500';

  return (
    <div className="space-y-1">
      <div className="flex items-center justify-between gap-2 text-xs">
        <span className="font-medium text-[#0F172A] dark:text-[#F1F5F9]">{label}</span>
        <div className="flex items-center gap-2">
          <OriginLabel kind={origin} />
          <span className="font-mono text-xs font-semibold text-[#0F172A] tabular dark:text-[#F1F5F9]">
            {value.toFixed(4)} bits/byte
          </span>
        </div>
      </div>
      <div className="h-2 w-full overflow-hidden rounded-full bg-[#E2E8F0] dark:bg-[#1E293B]">
        <div className={`h-full rounded-full ${barColor}`} style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

function PngSection({ png, hideSensitive }: { png: PngForensicsData; hideSensitive: boolean }) {
  return (
    <div className="space-y-5">
      {/* PNG Image Facts */}
      <section className="rounded-xl border border-[#E2E7EF] bg-white p-5 dark:border-[#1F2837] dark:bg-[#10151E]">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#EEF2F6] pb-3 dark:border-[#192130]">
          <h3 className="font-display text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
            PNG Structure &amp; Image Facts
          </h3>
          <OriginLabel kind="stored" />
        </div>

        {(png.crcErrors > 0 || png.trailingBytesCount > 0 || !png.signatureValid) && (
          <div
            role="alert"
            className="mt-4 flex items-start gap-2.5 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-800 dark:border-red-900/60 dark:bg-red-950/40 dark:text-red-200"
          >
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
            <div className="space-y-0.5">
              {!png.signatureValid && <p>Invalid PNG 8-byte signature detected.</p>}
              {png.crcErrors > 0 && (
                <p>
                  Detected <strong className="tabular">{png.crcErrors}</strong> chunk CRC-32 mismatch(es). This may indicate corruption or manual byte modification.
                </p>
              )}
              {png.trailingBytesCount > 0 && (
                <p>
                  Found <strong className="tabular">{png.trailingBytesCount.toLocaleString()}</strong> trailing byte(s) appended after IEND. Appended data may contain hidden payloads or metadata.
                  {png.trailingBytesPreviewHex && (
                    <span className="mt-1 block break-all font-mono text-[10px] opacity-90">
                      Preview (hex): {png.trailingBytesPreviewHex}
                    </span>
                  )}
                </p>
              )}
            </div>
          </div>
        )}

        <dl className="mt-4 grid grid-cols-2 gap-x-6 gap-y-3 text-xs sm:grid-cols-3 lg:grid-cols-4">
          <div>
            <dt className="text-[#64748B] dark:text-[#94A3B8]">Dimensions</dt>
            <dd className="mt-0.5 font-mono font-semibold text-[#0F172A] tabular dark:text-[#F1F5F9]">
              {png.ihdr ? `${png.ihdr.width}×${png.ihdr.height}` : '—'}
            </dd>
          </div>
          <div>
            <dt className="text-[#64748B] dark:text-[#94A3B8]">Aspect Ratio / Pixels</dt>
            <dd className="mt-0.5 font-mono text-[#0F172A] tabular dark:text-[#F1F5F9]">
              {png.imageFacts.aspectRatio ?? '—'} · {png.imageFacts.totalPixels.toLocaleString()} px
            </dd>
          </div>
          <div>
            <dt className="text-[#64748B] dark:text-[#94A3B8]">Color Mode / Depth</dt>
            <dd className="mt-0.5 font-mono text-[#0F172A] dark:text-[#F1F5F9]">
              {png.ihdr ? `${png.ihdr.colorTypeName} (${png.ihdr.bitDepth}-bit)` : '—'}
            </dd>
          </div>
          <div>
            <dt className="text-[#64748B] dark:text-[#94A3B8]">Interlace / Channels</dt>
            <dd className="mt-0.5 font-mono text-[#0F172A] dark:text-[#F1F5F9]">
              {png.ihdr?.interlaceName ?? '—'} · {png.imageFacts.channels} ch
            </dd>
          </div>
          <div>
            <dt className="text-[#64748B] dark:text-[#94A3B8]">IDAT Chunks</dt>
            <dd className="mt-0.5 font-mono text-[#0F172A] tabular dark:text-[#F1F5F9]">
              {png.idatCount} ({png.entropy.compressedIdatBytes.toLocaleString()} B)
            </dd>
          </div>
          <div>
            <dt className="text-[#64748B] dark:text-[#94A3B8]">Transparency / Animated</dt>
            <dd className="mt-0.5 text-[#0F172A] dark:text-[#F1F5F9]">
              {png.imageFacts.hasTransparency ? 'Yes' : 'No'} ·{' '}
              {png.imageFacts.isAnimated ? `Yes (${png.imageFacts.animationFrames ?? '?'} frames)` : 'No'}
            </dd>
          </div>
          <div>
            <dt className="text-[#64748B] dark:text-[#94A3B8]">DPI / Gamma</dt>
            <dd className="mt-0.5 font-mono text-[#0F172A] tabular dark:text-[#F1F5F9]">
              {png.imageFacts.dpiX ? `${png.imageFacts.dpiX}×${png.imageFacts.dpiY}` : '—'} ·{' '}
              {png.imageFacts.gamma !== null ? png.imageFacts.gamma.toFixed(5) : '—'}
            </dd>
          </div>
          <div>
            <dt className="text-[#64748B] dark:text-[#94A3B8]">ICC / Embedded Thumb</dt>
            <dd className="mt-0.5 truncate text-[#0F172A] dark:text-[#F1F5F9]">
              {png.imageFacts.iccProfileName ?? 'None'} · {png.imageFacts.hasEmbeddedThumbnail ? 'Yes' : 'No'}
            </dd>
          </div>
        </dl>
      </section>

      {/* Color Analysis & Histograms */}
      {png.colorAnalysis.decoded && png.colorAnalysis.channels.length > 0 && (
        <section className="rounded-xl border border-[#E2E7EF] bg-white p-5 dark:border-[#1F2837] dark:bg-[#10151E]">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#EEF2F6] pb-3 dark:border-[#192130]">
            <h3 className="font-display text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
              Decoded Pixel &amp; Color Analysis
            </h3>
            <OriginLabel kind="derived" />
          </div>

          <dl className="mt-4 grid grid-cols-2 gap-4 text-xs sm:grid-cols-4">
            <div>
              <dt className="text-[#64748B] dark:text-[#94A3B8]">Unique RGBA Colors</dt>
              <dd className="mt-0.5 font-mono font-semibold text-[#0F172A] tabular dark:text-[#F1F5F9]">
                {png.colorAnalysis.uniqueRgbaCount?.toLocaleString() ?? '—'}
              </dd>
            </div>
            <div>
              <dt className="text-[#64748B] dark:text-[#94A3B8]">Alpha Range</dt>
              <dd className="mt-0.5 font-mono text-[#0F172A] tabular dark:text-[#F1F5F9]">
                {png.colorAnalysis.alphaMin !== null ? `${png.colorAnalysis.alphaMin} – ${png.colorAnalysis.alphaMax}` : '—'}
              </dd>
            </div>
            <div>
              <dt className="text-[#64748B] dark:text-[#94A3B8]">Fully Opaque Pixels</dt>
              <dd className="mt-0.5 font-mono text-[#0F172A] tabular dark:text-[#F1F5F9]">
                {png.colorAnalysis.fullyOpaquePixels?.toLocaleString() ?? '—'}
              </dd>
            </div>
            <div>
              <dt className="text-[#64748B] dark:text-[#94A3B8]">Fully Transparent Pixels</dt>
              <dd className="mt-0.5 font-mono text-[#0F172A] tabular dark:text-[#F1F5F9]">
                {png.colorAnalysis.fullyTransparentPixels?.toLocaleString() ?? '—'}
              </dd>
            </div>
          </dl>

          <div className="mt-4 grid grid-cols-1 gap-3 md:grid-cols-2">
            {png.colorAnalysis.channels.map((ch) => (
              <SvgHistogram key={ch.channel} channel={ch} />
            ))}
          </div>
        </section>
      )}

      {/* Entropy & Compression */}
      <section className="rounded-xl border border-[#E2E7EF] bg-white p-5 dark:border-[#1F2837] dark:bg-[#10151E]">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#EEF2F6] pb-3 dark:border-[#192130]">
          <h3 className="font-display text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
            Entropy &amp; Compression Profile
          </h3>
          <OriginLabel kind="statistical" />
        </div>
        <div className="mt-4 space-y-3">
          <EntropyBar label="Whole File" value={png.entropy.wholeFile} origin="statistical" />
          <EntropyBar label="Combined RGB Bytes" value={png.entropy.combinedRgb} origin="statistical" />
          <EntropyBar label="Red Channel (R)" value={png.entropy.perChannel.R} origin="statistical" />
          <EntropyBar label="Green Channel (G)" value={png.entropy.perChannel.G} origin="statistical" />
          <EntropyBar label="Blue Channel (B)" value={png.entropy.perChannel.B} origin="statistical" />
          {png.entropy.perChannel.A !== null && (
            <EntropyBar label="Alpha Channel (A)" value={png.entropy.perChannel.A} origin="statistical" />
          )}
        </div>
        {png.entropy.compressionRatio !== null && (
          <p className="mt-4 border-t border-[#EEF2F6] pt-3 font-mono text-xs text-[#64748B] tabular dark:border-[#192130] dark:text-[#94A3B8]">
            IDAT compressed {png.entropy.compressedIdatBytes.toLocaleString()} B vs decompressed{' '}
            {png.entropy.decompressedBytes?.toLocaleString() ?? '—'} B (ratio{' '}
            {png.entropy.compressionRatio.toFixed(4)})
          </p>
        )}
      </section>

      {/* Statistical Hidden-Data Screening */}
      <section className="rounded-xl border border-[#E2E7EF] bg-white p-5 dark:border-[#1F2837] dark:bg-[#10151E]">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#EEF2F6] pb-3 dark:border-[#192130]">
          <h3 className="font-display text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
            LSB Extraction, NIST Tests &amp; Neighbor Correlation
          </h3>
          <OriginLabel kind="statistical" />
        </div>

        {png.lsbExtraction.length > 0 && (
          <div className="mt-4 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-[#E2E7EF] text-[#64748B] dark:border-[#1F2837] dark:text-[#94A3B8]">
                  <th className="py-2 pr-3 font-medium">LSB Stream</th>
                  <th className="py-2 pr-3 font-medium">Bytes Extracted</th>
                  <th className="py-2 pr-3 font-medium">% Zeros</th>
                  <th className="py-2 pr-3 font-medium">% Ones</th>
                  <th className="py-2 font-medium">Entropy</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EEF2F6] font-mono tabular dark:divide-[#192130]">
                {png.lsbExtraction.map((row) => (
                  <tr key={row.channel}>
                    <td className="py-2 pr-3 font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                      {row.channel} LSB
                    </td>
                    <td className="py-2 pr-3 text-[#334155] dark:text-[#CBD5E1]">
                      {row.bytesExtracted.toLocaleString()}
                    </td>
                    <td className="py-2 pr-3 text-[#334155] dark:text-[#CBD5E1]">
                      {row.zerosPercent.toFixed(2)}%
                    </td>
                    <td className="py-2 pr-3 text-[#334155] dark:text-[#CBD5E1]">
                      {row.onesPercent.toFixed(2)}%
                    </td>
                    <td className="py-2 text-[#334155] dark:text-[#CBD5E1]">
                      {row.entropy.toFixed(4)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {(png.chiSquare || png.nistTests.length > 0) && (
          <div className="mt-5 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-[#E2E7EF] text-[#64748B] dark:border-[#1F2837] dark:text-[#94A3B8]">
                  <th className="py-2 pr-3 font-medium">Statistical Test</th>
                  <th className="py-2 pr-3 font-medium">Statistic</th>
                  <th className="py-2 pr-3 font-medium">p-value</th>
                  <th className="py-2 pr-3 font-medium">Outcome</th>
                  <th className="py-2 font-medium">Notes</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EEF2F6] dark:divide-[#192130]">
                {png.chiSquare && (
                  <tr>
                    <td className="py-2 pr-3 font-medium text-[#0F172A] dark:text-[#F1F5F9]">
                      Chi-Square PoV (df={png.chiSquare.degreesOfFreedom})
                    </td>
                    <td className="py-2 pr-3 font-mono tabular text-[#334155] dark:text-[#CBD5E1]">
                      {png.chiSquare.chiSquare.toFixed(3)}
                    </td>
                    <td className="py-2 pr-3 font-mono tabular text-[#334155] dark:text-[#CBD5E1]">
                      {png.chiSquare.pValue.toFixed(4)}
                    </td>
                    <td className="py-2 pr-3 font-mono text-[11px] text-[#475569] dark:text-[#94A3B8]">
                      PoV Check
                    </td>
                    <td className="py-2 text-[#64748B] dark:text-[#94A3B8]">
                      {png.chiSquare.interpretation}
                    </td>
                  </tr>
                )}
                {png.nistTests.map((t) => (
                  <tr key={t.name}>
                    <td className="py-2 pr-3 font-medium text-[#0F172A] dark:text-[#F1F5F9]">
                      {t.name}
                    </td>
                    <td className="py-2 pr-3 font-mono tabular text-[#334155] dark:text-[#CBD5E1]">
                      {t.statistic.toFixed(4)}
                    </td>
                    <td className="py-2 pr-3 font-mono tabular text-[#334155] dark:text-[#CBD5E1]">
                      {t.pValue.toFixed(4)}
                    </td>
                    <td className="py-2 pr-3 font-mono text-[11px]">
                      <span
                        className={
                          t.passed
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : 'text-amber-700 dark:text-amber-400'
                        }
                      >
                        {t.passed ? 'Random-like' : 'Non-uniform'}
                      </span>
                    </td>
                    <td className="py-2 text-[#64748B] dark:text-[#94A3B8]">{t.note}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {png.neighborCorrelation && (
          <dl className="mt-5 grid grid-cols-2 gap-3 border-t border-[#EEF2F6] pt-4 text-xs sm:grid-cols-3 lg:grid-cols-6 dark:border-[#192130]">
            {[
              ['H-Corr R', png.neighborCorrelation.horizontalR],
              ['V-Corr R', png.neighborCorrelation.verticalR],
              ['H-Corr G', png.neighborCorrelation.horizontalG],
              ['V-Corr G', png.neighborCorrelation.verticalG],
              ['H-Corr B', png.neighborCorrelation.horizontalB],
              ['V-Corr B', png.neighborCorrelation.verticalB],
            ].map(([lbl, val]) => (
              <div key={String(lbl)}>
                <dt className="text-[#64748B] dark:text-[#94A3B8]">{lbl}</dt>
                <dd className="mt-0.5 font-mono font-semibold text-[#0F172A] tabular dark:text-[#F1F5F9]">
                  {Number(val).toFixed(4)}
                </dd>
              </div>
            ))}
          </dl>
        )}
      </section>

      {/* 24 RGB Bit Planes Grid */}
      {png.bitPlanes.length > 0 && (
        <section className="rounded-xl border border-[#E2E7EF] bg-white p-5 dark:border-[#1F2837] dark:bg-[#10151E]">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#EEF2F6] pb-3 dark:border-[#192130]">
            <div>
              <h3 className="font-display text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                24 RGB Bit Planes (R0–R7, G0–G7, B0–B7)
              </h3>
              <p className="mt-0.5 text-xs text-[#64748B] dark:text-[#94A3B8]">
                Bit 0 is the least significant bit (LSB). Natural photos show smooth structure in upper planes and noise-like patterns in bit 0.
              </p>
            </div>
            <OriginLabel kind="derived" />
          </div>

          <div className="mt-4 grid grid-cols-4 gap-2.5 sm:grid-cols-6 md:grid-cols-8">
            {png.bitPlanes.map((plane) => (
              <figure
                key={`${plane.channel}${plane.bit}`}
                className="overflow-hidden rounded-lg border border-[#E2E7EF] bg-[#0F172A] dark:border-[#1F2837]"
              >
                {plane.previewDataUrl ? (
                  <img
                    src={plane.previewDataUrl}
                    alt={`${plane.channel} bit plane ${plane.bit}`}
                    className="aspect-square w-full object-cover"
                    style={{ imageRendering: 'pixelated' }}
                    loading="lazy"
                  />
                ) : (
                  <div className="flex aspect-square items-center justify-center text-[10px] text-[#64748B]">
                    N/A
                  </div>
                )}
                <figcaption className="flex items-center justify-between bg-white px-1.5 py-1 font-mono text-[10px] tabular dark:bg-[#0D121A]">
                  <span className="font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                    {plane.channel}
                    {plane.bit}
                  </span>
                  <span className="text-[#64748B] dark:text-[#94A3B8]">
                    {plane.onesPercent.toFixed(1)}%
                  </span>
                </figcaption>
              </figure>
            ))}
          </div>
        </section>
      )}

      {/* Chunk Structure & CRC Table */}
      <section className="rounded-xl border border-[#E2E7EF] bg-white p-5 dark:border-[#1F2837] dark:bg-[#10151E]">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#EEF2F6] pb-3 dark:border-[#192130]">
          <h3 className="font-display text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
            PNG Chunk Table ({png.chunks.length} chunks)
          </h3>
          <OriginLabel kind="stored" />
        </div>
        <div className="mt-3 max-h-[360px] overflow-auto scope-scroll">
          <table className="w-full text-left text-xs">
            <thead className="sticky top-0 bg-white dark:bg-[#10151E]">
              <tr className="border-b border-[#E2E7EF] text-[#64748B] dark:border-[#1F2837] dark:text-[#94A3B8]">
                <th className="py-2 pr-3 font-medium">Offset</th>
                <th className="py-2 pr-3 font-medium">Type</th>
                <th className="py-2 pr-3 font-medium">Length</th>
                <th className="py-2 pr-3 font-medium">CRC-32</th>
                <th className="py-2 font-medium">Detail</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#EEF2F6] font-mono tabular dark:divide-[#192130]">
              {png.chunks.slice(0, 120).map((chunk) => (
                <tr key={`${chunk.offset}-${chunk.type}`}>
                  <td className="py-1.5 pr-3 text-[#64748B] dark:text-[#94A3B8]">
                    0x{chunk.offset.toString(16).toUpperCase().padStart(6, '0')}
                  </td>
                  <td className="py-1.5 pr-3 font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
                    {chunk.type}
                  </td>
                  <td className="py-1.5 pr-3 text-[#334155] dark:text-[#CBD5E1]">
                    {chunk.length.toLocaleString()} B
                  </td>
                  <td className="py-1.5 pr-3">
                    <span
                      className={
                        chunk.crcValid
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : 'font-semibold text-red-700 dark:text-red-400'
                      }
                    >
                      {chunk.crcValid ? 'OK' : `FAIL (${chunk.crcActualHex}≠${chunk.crcExpectedHex})`}
                    </span>
                  </td>
                  <td className="py-1.5 font-sans text-[#475569] dark:text-[#94A3B8]">
                    {hideSensitive &&
                    (chunk.type === 'tEXt' || chunk.type === 'zTXt' || chunk.type === 'iTXt' || chunk.type === 'eXIf')
                      ? REDACTED
                      : chunk.detail ?? (chunk.critical ? 'Critical' : 'Ancillary')}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {png.chunks.length > 120 && (
            <p className="mt-2 text-xs text-[#64748B] dark:text-[#94A3B8]">
              Showing first 120 of {png.chunks.length} chunks. Export JSON for the complete chunk list.
            </p>
          )}
        </div>
      </section>
    </div>
  );
}

export function ForensicsTab({ forensics, hideSensitive }: ForensicsTabProps) {
  if (!forensics) {
    return (
      <div className="rounded-xl border border-[#E2E7EF] bg-white p-8 text-center text-sm text-[#64748B] dark:border-[#1F2837] dark:bg-[#10151E] dark:text-[#94A3B8]">
        Forensics analysis data is not available for this saved inspection. Re-upload the file to run the full byte-level engine.
      </div>
    );
  }

  const { overallAssessment, stegoAssessment, missingMetadataChecklist } = forensics;
  const stegoTone =
    stegoAssessment.verdict === 'suspicious'
      ? 'border-red-200 bg-red-50 text-red-900 dark:border-red-900/60 dark:bg-red-950/35 dark:text-red-200'
      : stegoAssessment.verdict === 'inconclusive'
        ? 'border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-800/60 dark:bg-amber-950/30 dark:text-amber-200'
        : 'border-emerald-200 bg-emerald-50 text-emerald-900 dark:border-emerald-900/60 dark:bg-emerald-950/30 dark:text-emerald-200';

  const StegoIcon =
    stegoAssessment.verdict === 'suspicious'
      ? ShieldAlert
      : stegoAssessment.verdict === 'inconclusive'
        ? HelpCircle
        : CheckCircle2;

  return (
    <div className="space-y-5">
      {/* Overall Forensic Assessment */}
      <section className="rounded-xl border border-[#E2E7EF] bg-white p-5 dark:border-[#1F2837] dark:bg-[#10151E]">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#EEF2F6] pb-3 dark:border-[#192130]">
          <h2 className="font-display text-base font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
            Overall Forensic Assessment
          </h2>
          <OriginLabel kind="derived" />
        </div>
        <dl className="mt-4 grid grid-cols-2 gap-4 text-xs sm:grid-cols-4">
          <div>
            <dt className="text-[#64748B] dark:text-[#94A3B8]">Format / Class</dt>
            <dd className="mt-0.5 font-medium text-[#0F172A] dark:text-[#F1F5F9]">
              {overallAssessment.format} · {overallAssessment.dimensionsClass}
            </dd>
          </div>
          <div>
            <dt className="text-[#64748B] dark:text-[#94A3B8]">Transparency</dt>
            <dd className="mt-0.5 font-medium text-[#0F172A] dark:text-[#F1F5F9]">
              {overallAssessment.transparency}
            </dd>
          </div>
          <div>
            <dt className="text-[#64748B] dark:text-[#94A3B8]">Metadata Richness</dt>
            <dd className="mt-0.5 font-medium text-[#0F172A] dark:text-[#F1F5F9]">
              {overallAssessment.metadataRichness}
            </dd>
          </div>
          <div>
            <dt className="text-[#64748B] dark:text-[#94A3B8]">Integrity</dt>
            <dd
              className={`mt-0.5 font-semibold ${
                overallAssessment.integrityStatus === 'invalid'
                  ? 'text-red-700 dark:text-red-400'
                  : overallAssessment.integrityStatus === 'warning'
                    ? 'text-amber-700 dark:text-amber-400'
                    : 'text-emerald-700 dark:text-emerald-400'
              }`}
            >
              {overallAssessment.integritySummary}
            </dd>
          </div>
        </dl>
        <p className="mt-4 border-t border-[#EEF2F6] pt-3 text-xs leading-relaxed text-[#334155] dark:border-[#192130] dark:text-[#CBD5E1]">
          {overallAssessment.conclusion}
        </p>
        <div className="mt-4">
          <EntropyBar label="Full-File Shannon Entropy" value={forensics.fullFileEntropy} origin="statistical" />
        </div>
      </section>

      {/* Steganography Screening Verdict */}
      <section className={`rounded-xl border p-5 ${stegoTone}`}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <StegoIcon className="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
            <div>
              <h3 className="font-display text-sm font-semibold">
                Hidden-Data Screening: {stegoAssessment.verdictLabel}
              </h3>
              <p className="mt-0.5 font-mono text-[11px] uppercase tracking-wider opacity-80">
                Confidence: {stegoAssessment.confidence} · Statistical
              </p>
            </div>
          </div>
        </div>
        <p className="mt-3 text-xs leading-relaxed">{stegoAssessment.summary}</p>
        {stegoAssessment.reasons.length > 0 && (
          <ul className="mt-3 list-disc space-y-1 pl-5 text-xs">
            {stegoAssessment.reasons.map((r, i) => (
              <li key={i}>{r}</li>
            ))}
          </ul>
        )}
        <div className="mt-4 border-t border-current/15 pt-3 text-[11px] opacity-90">
          <p className="font-semibold">Limits of screening:</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-4">
            {stegoAssessment.limits.map((lim, i) => (
              <li key={i}>{lim}</li>
            ))}
          </ul>
        </div>
      </section>

      {/* Missing Metadata Checklist */}
      <section className="rounded-xl border border-[#E2E7EF] bg-white p-5 dark:border-[#1F2837] dark:bg-[#10151E]">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#EEF2F6] pb-3 dark:border-[#192130]">
          <h3 className="font-display text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
            Missing Metadata Checklist
          </h3>
          <OriginLabel kind="derived" />
        </div>
        <ul className="mt-4 grid grid-cols-1 gap-2.5 text-xs sm:grid-cols-2">
          {missingMetadataChecklist.map((item) => (
            <li
              key={item.key}
              className="flex items-start justify-between gap-3 rounded-lg border border-[#EEF2F6] bg-[#F8FAFC] px-3 py-2 dark:border-[#192130] dark:bg-[#0D121A]"
            >
              <div className="min-w-0">
                <span className="font-medium text-[#0F172A] dark:text-[#F1F5F9]">{item.label}</span>
                {item.present && item.valuePreview && (
                  <p className="mt-0.5 truncate font-mono text-[11px] text-[#64748B] dark:text-[#94A3B8]">
                    {hideSensitive && item.sensitive ? REDACTED : item.valuePreview}
                  </p>
                )}
              </div>
              <span
                className={`shrink-0 font-mono text-[11px] font-medium ${
                  item.present
                    ? 'text-emerald-700 dark:text-emerald-400'
                    : 'text-[#94A3B8] dark:text-[#64748B]'
                }`}
              >
                {item.present ? 'Present' : 'Absent'}
              </span>
            </li>
          ))}
        </ul>
        <p className="mt-3 flex items-start gap-2 text-[11px] text-[#64748B] dark:text-[#94A3B8]">
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>{forensics.missingMetadataNote}</span>
        </p>
      </section>

      {/* Format-specific Deep Forensics */}
      {forensics.png && <PngSection png={forensics.png} hideSensitive={hideSensitive} />}

      {forensics.jpeg && (
        <section className="rounded-xl border border-[#E2E7EF] bg-white p-5 dark:border-[#1F2837] dark:bg-[#10151E]">
          <div className="flex items-center justify-between border-b border-[#EEF2F6] pb-3 dark:border-[#192130]">
            <h3 className="font-display text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
              JPEG Deep Structure ({forensics.jpeg.encoding})
            </h3>
            <OriginLabel kind="stored" />
          </div>
          {forensics.jpeg.bytesAfterEoi > 0 && (
            <p className="mt-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900 dark:border-amber-800/60 dark:bg-amber-950/30 dark:text-amber-200">
              Detected {forensics.jpeg.bytesAfterEoi.toLocaleString()} trailing byte(s) after EOI marker (FF D9).
            </p>
          )}
          <dl className="mt-4 grid grid-cols-2 gap-4 text-xs sm:grid-cols-4">
            <div>
              <dt className="text-[#64748B] dark:text-[#94A3B8]">Subsampling</dt>
              <dd className="mt-0.5 font-mono text-[#0F172A] dark:text-[#F1F5F9]">
                {forensics.jpeg.subsampling ?? '—'}
              </dd>
            </div>
            <div>
              <dt className="text-[#64748B] dark:text-[#94A3B8]">DQT Tables</dt>
              <dd className="mt-0.5 font-mono text-[#0F172A] tabular dark:text-[#F1F5F9]">
                {forensics.jpeg.quantizationTables.length}
              </dd>
            </div>
            <div>
              <dt className="text-[#64748B] dark:text-[#94A3B8]">Embedded Thumbs</dt>
              <dd className="mt-0.5 font-mono text-[#0F172A] tabular dark:text-[#F1F5F9]">
                {forensics.jpeg.embeddedThumbCount}
              </dd>
            </div>
            <div>
              <dt className="text-[#64748B] dark:text-[#94A3B8]">Segments Parsed</dt>
              <dd className="mt-0.5 font-mono text-[#0F172A] tabular dark:text-[#F1F5F9]">
                {forensics.jpeg.segments.length}
              </dd>
            </div>
          </dl>
        </section>
      )}

      {forensics.genericImage && (
        <section className="rounded-xl border border-[#E2E7EF] bg-white p-5 dark:border-[#1F2837] dark:bg-[#10151E]">
          <div className="flex items-center justify-between border-b border-[#EEF2F6] pb-3 dark:border-[#192130]">
            <h3 className="font-display text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
              {forensics.genericImage.format} Container Forensics
            </h3>
            <OriginLabel kind="stored" />
          </div>
          <dl className="mt-4 grid grid-cols-3 gap-4 text-xs">
            <div>
              <dt className="text-[#64748B] dark:text-[#94A3B8]">Frames</dt>
              <dd className="mt-0.5 font-mono text-[#0F172A] tabular dark:text-[#F1F5F9]">
                {forensics.genericImage.framesCount ?? '—'}
              </dd>
            </div>
            <div>
              <dt className="text-[#64748B] dark:text-[#94A3B8]">Chunks</dt>
              <dd className="mt-0.5 font-mono text-[#0F172A] tabular dark:text-[#F1F5F9]">
                {forensics.genericImage.chunks.length}
              </dd>
            </div>
            <div>
              <dt className="text-[#64748B] dark:text-[#94A3B8]">Trailing Bytes</dt>
              <dd className="mt-0.5 font-mono text-[#0F172A] tabular dark:text-[#F1F5F9]">
                {forensics.genericImage.trailingBytes.toLocaleString()}
              </dd>
            </div>
          </dl>
        </section>
      )}

      {forensics.pdf && (
        <section className="rounded-xl border border-[#E2E7EF] bg-white p-5 dark:border-[#1F2837] dark:bg-[#10151E]">
          <div className="flex items-center justify-between border-b border-[#EEF2F6] pb-3 dark:border-[#192130]">
            <h3 className="font-display text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
              PDF Structural Forensics (v{forensics.pdf.version ?? '?'})
            </h3>
            <OriginLabel kind="stored" />
          </div>
          <dl className="mt-4 grid grid-cols-2 gap-4 text-xs sm:grid-cols-4">
            <div>
              <dt className="text-[#64748B] dark:text-[#94A3B8]">Revisions (%%EOF)</dt>
              <dd className="mt-0.5 font-mono font-semibold text-[#0F172A] tabular dark:text-[#F1F5F9]">
                {forensics.pdf.revisionCount} {forensics.pdf.incrementalUpdates ? '(Incremental)' : ''}
              </dd>
            </div>
            <div>
              <dt className="text-[#64748B] dark:text-[#94A3B8]">Objects / Pages</dt>
              <dd className="mt-0.5 font-mono text-[#0F172A] tabular dark:text-[#F1F5F9]">
                {forensics.pdf.objectCount ?? '—'} / {forensics.pdf.pageCount ?? '—'}
              </dd>
            </div>
            <div>
              <dt className="text-[#64748B] dark:text-[#94A3B8]">Encrypted / Forms</dt>
              <dd className="mt-0.5 text-[#0F172A] dark:text-[#F1F5F9]">
                {forensics.pdf.encrypted ? 'Yes' : 'No'} · {forensics.pdf.hasForms ? 'AcroForm' : 'None'}
              </dd>
            </div>
            <div>
              <dt className="text-[#64748B] dark:text-[#94A3B8]">JavaScript / Trailing</dt>
              <dd className="mt-0.5 font-mono text-[#0F172A] tabular dark:text-[#F1F5F9]">
                {forensics.pdf.hasJavaScript ? 'Yes' : 'No'} · {forensics.pdf.trailingBytesAfterEof.toLocaleString()} B
              </dd>
            </div>
            <div>
              <dt className="text-[#64748B] dark:text-[#94A3B8]">Producer</dt>
              <dd className="mt-0.5 truncate text-[#0F172A] dark:text-[#F1F5F9]">
                {hideSensitive && forensics.pdf.producer ? REDACTED : forensics.pdf.producer ?? '—'}
              </dd>
            </div>
            <div>
              <dt className="text-[#64748B] dark:text-[#94A3B8]">Creator</dt>
              <dd className="mt-0.5 truncate text-[#0F172A] dark:text-[#F1F5F9]">
                {hideSensitive && forensics.pdf.creator ? REDACTED : forensics.pdf.creator ?? '—'}
              </dd>
            </div>
            <div>
              <dt className="text-[#64748B] dark:text-[#94A3B8]">Fonts Detected</dt>
              <dd className="mt-0.5 font-mono text-[#0F172A] tabular dark:text-[#F1F5F9]">
                {forensics.pdf.fonts.length}
              </dd>
            </div>
            <div>
              <dt className="text-[#64748B] dark:text-[#94A3B8]">Embedded Files</dt>
              <dd className="mt-0.5 font-mono text-[#0F172A] tabular dark:text-[#F1F5F9]">
                {forensics.pdf.embeddedFileNames.length}
              </dd>
            </div>
          </dl>
        </section>
      )}

      {forensics.office && (
        <section className="rounded-xl border border-[#E2E7EF] bg-white p-5 dark:border-[#1F2837] dark:bg-[#10151E]">
          <div className="flex items-center justify-between border-b border-[#EEF2F6] pb-3 dark:border-[#192130]">
            <h3 className="font-display text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
              Office / ODF Forensics ({forensics.office.docType.toUpperCase()})
            </h3>
            <OriginLabel kind="stored" />
          </div>
          <dl className="mt-4 grid grid-cols-2 gap-4 text-xs sm:grid-cols-4">
            <div>
              <dt className="text-[#64748B] dark:text-[#94A3B8]">Author</dt>
              <dd className="mt-0.5 truncate text-[#0F172A] dark:text-[#F1F5F9]">
                {hideSensitive && forensics.office.author ? REDACTED : forensics.office.author ?? '—'}
              </dd>
            </div>
            <div>
              <dt className="text-[#64748B] dark:text-[#94A3B8]">Last Modified By</dt>
              <dd className="mt-0.5 truncate text-[#0F172A] dark:text-[#F1F5F9]">
                {hideSensitive && forensics.office.lastModifiedBy ? REDACTED : forensics.office.lastModifiedBy ?? '—'}
              </dd>
            </div>
            <div>
              <dt className="text-[#64748B] dark:text-[#94A3B8]">Company</dt>
              <dd className="mt-0.5 truncate text-[#0F172A] dark:text-[#F1F5F9]">
                {hideSensitive && forensics.office.company ? REDACTED : forensics.office.company ?? '—'}
              </dd>
            </div>
            <div>
              <dt className="text-[#64748B] dark:text-[#94A3B8]">Revision / Edit Time</dt>
              <dd className="mt-0.5 font-mono text-[#0F172A] tabular dark:text-[#F1F5F9]">
                {forensics.office.revision ?? '—'} · {forensics.office.totalEditTimeMinutes !== null ? `${forensics.office.totalEditTimeMinutes}m` : '—'}
              </dd>
            </div>
            <div>
              <dt className="text-[#64748B] dark:text-[#94A3B8]">Macros (VBA)</dt>
              <dd className={`mt-0.5 font-medium ${forensics.office.hasMacros ? 'text-red-700 dark:text-red-400' : 'text-[#0F172A] dark:text-[#F1F5F9]'}`}>
                {forensics.office.hasMacros ? 'Present (vbaProject)' : 'None'}
              </dd>
            </div>
            <div>
              <dt className="text-[#64748B] dark:text-[#94A3B8]">Comments / Tracked</dt>
              <dd className="mt-0.5 text-[#0F172A] dark:text-[#F1F5F9]">
                {forensics.office.commentCount} · {forensics.office.hasTrackedChanges ? 'Tracked changes' : 'No tracked changes'}
              </dd>
            </div>
            <div>
              <dt className="text-[#64748B] dark:text-[#94A3B8]">Embedded Objects</dt>
              <dd className="mt-0.5 font-mono text-[#0F172A] tabular dark:text-[#F1F5F9]">
                {forensics.office.embeddedObjectsCount}
              </dd>
            </div>
            <div>
              <dt className="text-[#64748B] dark:text-[#94A3B8]">Hidden Sheets / External Links</dt>
              <dd className="mt-0.5 font-mono text-[#0F172A] tabular dark:text-[#F1F5F9]">
                {forensics.office.hiddenSheetsOrSlides.length} / {forensics.office.externalLinks.length}
              </dd>
            </div>
          </dl>
        </section>
      )}

      {forensics.media && (
        <section className="rounded-xl border border-[#E2E7EF] bg-white p-5 dark:border-[#1F2837] dark:bg-[#10151E]">
          <div className="flex items-center justify-between border-b border-[#EEF2F6] pb-3 dark:border-[#192130]">
            <h3 className="font-display text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
              Video / Audio Container Forensics
            </h3>
            <OriginLabel kind="stored" />
          </div>
          <dl className="mt-4 grid grid-cols-2 gap-4 text-xs sm:grid-cols-4">
            <div>
              <dt className="text-[#64748B] dark:text-[#94A3B8]">Streams / Boxes</dt>
              <dd className="mt-0.5 font-mono text-[#0F172A] tabular dark:text-[#F1F5F9]">
                {forensics.media.streams.length} / {forensics.media.containerBoxes.length}
              </dd>
            </div>
            <div>
              <dt className="text-[#64748B] dark:text-[#94A3B8]">Display Resolution</dt>
              <dd className="mt-0.5 font-mono text-[#0F172A] tabular dark:text-[#F1F5F9]">
                {forensics.media.displayResolution ?? '—'}
                {forensics.media.rawRotation ? ` (${forensics.media.rawRotation}°)` : ''}
              </dd>
            </div>
            <div>
              <dt className="text-[#64748B] dark:text-[#94A3B8]">Chapters / Cover Art</dt>
              <dd className="mt-0.5 text-[#0F172A] dark:text-[#F1F5F9]">
                {forensics.media.chapters.length} · {forensics.media.coverArtPresent ? 'Yes' : 'No'}
              </dd>
            </div>
            <div>
              <dt className="text-[#64748B] dark:text-[#94A3B8]">Encoder Traces</dt>
              <dd className="mt-0.5 truncate text-[#0F172A] dark:text-[#F1F5F9]">
                {hideSensitive && forensics.media.encoderTraces.length > 0
                  ? REDACTED
                  : forensics.media.encoderTraces.join(', ') || 'None'}
              </dd>
            </div>
          </dl>
        </section>
      )}

      {/* Embedded Signatures & Printable Strings */}
      <section className="rounded-xl border border-[#E2E7EF] bg-white p-5 dark:border-[#1F2837] dark:bg-[#10151E]">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#EEF2F6] pb-3 dark:border-[#192130]">
          <h3 className="font-display text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9]">
            Embedded Signatures &amp; Strings Summary
          </h3>
          <OriginLabel kind="derived" />
        </div>
        <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2">
          <div>
            <p className="text-xs font-medium text-[#0F172A] dark:text-[#F1F5F9]">
              Signature Scan Hits ({forensics.signatureHits.length})
            </p>
            {forensics.signatureHits.length === 0 ? (
              <p className="mt-1.5 text-xs text-[#64748B] dark:text-[#94A3B8]">
                No secondary file signatures detected in scanned streams.
              </p>
            ) : (
              <ul className="mt-2 space-y-1 font-mono text-[11px] text-[#334155] tabular dark:text-[#CBD5E1]">
                {forensics.signatureHits.slice(0, 12).map((hit, i) => (
                  <li key={i}>
                    [{hit.location}] 0x{hit.offset.toString(16).toUpperCase()} — {hit.signature} ({hit.mimeHint})
                  </li>
                ))}
              </ul>
            )}
          </div>
          <div>
            <p className="text-xs font-medium text-[#0F172A] dark:text-[#F1F5F9]">
              Printable Strings ({forensics.stringsSummary.totalCount.toLocaleString()} total ·{' '}
              {forensics.stringsSummary.urlCount} URLs · {forensics.stringsSummary.emailCount} emails)
            </p>
            {hideSensitive ? (
              <p className="mt-1.5 text-xs text-[#64748B] dark:text-[#94A3B8]">
                String previews are omitted in privacy-redacted mode.
              </p>
            ) : forensics.stringsSummary.sample.length === 0 ? (
              <p className="mt-1.5 text-xs text-[#64748B] dark:text-[#94A3B8]">
                No printable ASCII string samples extracted.
              </p>
            ) : (
              <ul className="mt-2 space-y-1 font-mono text-[11px] text-[#475569] dark:text-[#94A3B8]">
                {forensics.stringsSummary.sample.slice(0, 8).map((s, i) => (
                  <li key={i} className="truncate">
                    {s}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}
