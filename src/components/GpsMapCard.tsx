import 'leaflet/dist/leaflet.css';
import L from 'leaflet';
import { Clock, Compass, ExternalLink, EyeOff, MapPin } from 'lucide-react';
import { useEffect, useRef } from 'react';
import type { CaptureTimelineEvent, GpsMetadata } from '../types/metadata';

interface GpsMapCardProps {
  gps: GpsMetadata;
  timeline: CaptureTimelineEvent[];
  hideSensitive: boolean;
}

export function GpsMapCard({ gps, timeline, hideSensitive }: GpsMapCardProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);

  useEffect(() => {
    if (hideSensitive || !containerRef.current) return;

    if (mapRef.current) {
      mapRef.current.remove();
      mapRef.current = null;
    }

    const map = L.map(containerRef.current, {
      center: [gps.latitude, gps.longitude],
      zoom: 13,
      scrollWheelZoom: false,
      attributionControl: true,
    });

    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; OpenStreetMap contributors',
    }).addTo(map);

    L.circleMarker([gps.latitude, gps.longitude], {
      radius: 9,
      color: '#FFFFFF',
      weight: 3,
      fillColor: '#1D4ED8',
      fillOpacity: 1,
    })
      .addTo(map)
      .bindPopup(
        `<div style="font-size:12px;line-height:1.4"><strong>Embedded Location</strong><br/>${gps.formattedDecimal}</div>`
      );

    mapRef.current = map;

    return () => {
      map.remove();
      mapRef.current = null;
    };
  }, [gps.latitude, gps.longitude, gps.formattedDecimal, hideSensitive]);

  return (
    <section
      id="section-gps"
      aria-labelledby="gps-map-heading"
      className="overflow-hidden rounded-xl border border-[#E2E7EF] bg-white dark:border-[#1F2837] dark:bg-[#10151E]"
    >
      <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-[#E2E7EF] px-3.5 py-3 sm:gap-3 sm:px-5 sm:py-3.5 dark:border-[#1F2837]">
        <div className="min-w-0">
          <h3
            id="gps-map-heading"
            className="font-display text-sm font-semibold text-[#0F172A] dark:text-[#F1F5F9]"
          >
            Location Preview
          </h3>
          <p className="mt-0.5 truncate font-mono text-xs text-[#64748B] tabular dark:text-[#94A3B8]">
            {hideSensitive ? '[Redacted for privacy]' : gps.formattedDecimal}
            {!hideSensitive && gps.altitudeMeters !== null ? ` · ${gps.altitudeMeters.toFixed(1)} m` : ''}
          </p>
        </div>

        {!hideSensitive && (
          <a
            href={gps.googleMapsUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-[36px] items-center gap-1.5 rounded-lg border border-[#CBD5E1] bg-white px-3 py-1.5 text-xs font-medium text-[#0F172A] transition-colors hover:bg-[#F8FAFC] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#1D4ED8] dark:border-[#2A3446] dark:bg-[#1A2232] dark:text-[#F1F5F9] dark:hover:bg-[#232E42] whitespace-nowrap shrink-0"
          >
            <MapPin className="h-3.5 w-3.5 text-[#1D4ED8] dark:text-[#60A5FA]" aria-hidden="true" />
            <span>Google Maps</span>
            <ExternalLink className="h-3 w-3 opacity-70" aria-hidden="true" />
          </a>
        )}
      </div>

      {hideSensitive ? (
        <div className="flex h-[200px] flex-col items-center justify-center gap-2 bg-[#F8FAFC] px-6 text-center dark:bg-[#0D121A]">
          <EyeOff className="h-6 w-6 text-[#64748B] dark:text-[#94A3B8]" aria-hidden="true" />
          <p className="text-sm font-medium text-[#0F172A] dark:text-[#F1F5F9]">
            Map preview hidden for privacy
          </p>
          <p className="max-w-xs text-xs text-[#64748B] dark:text-[#94A3B8]">
            GPS coordinates, map snapshots, and raw location strings are omitted from exports.
          </p>
        </div>
      ) : (
        <>
          <div
            ref={containerRef}
            data-testid="gps-leaflet-map"
            className="h-[200px] w-full bg-[#E2E8F0] sm:h-[240px] dark:bg-[#0D121A]"
            aria-label={`Map showing coordinates ${gps.formattedDecimal}`}
          />
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#E2E7EF] px-3.5 py-3 text-xs text-[#64748B] sm:px-5 dark:border-[#1F2837] dark:text-[#94A3B8]">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
              {gps.direction && (
                <span className="inline-flex items-center gap-1 font-mono tabular text-[#0F172A] dark:text-[#E2E8F0]">
                  <Compass className="h-3.5 w-3.5 text-[#1D4ED8] dark:text-[#60A5FA]" aria-hidden="true" />
                  Heading {gps.direction}
                </span>
              )}
              <span>
                Note: Consumer GPS metadata is typically accurate within ~5–30 m outdoors; indoor fixes can drift significantly.
              </span>
            </div>
          </div>

          {timeline.length > 0 && (
            <div className="border-t border-[#E2E7EF] px-3.5 py-3 sm:px-5 dark:border-[#1F2837]">
              <p className="mb-2 flex items-center gap-1.5 text-[11px] font-semibold text-[#475569] dark:text-[#94A3B8]">
                <Clock className="h-3 w-3" aria-hidden="true" />
                Capture Timestamp Timeline (Original Stored Strings)
              </p>
              <div className="space-y-1.5">
                {timeline.slice(0, 5).map((ev, i) => (
                  <div
                    key={`${ev.label}-${i}`}
                    className="flex flex-wrap items-baseline justify-between gap-2 text-xs"
                  >
                    <span className="text-[#475569] dark:text-[#94A3B8]">
                      {ev.label}
                      {ev.timezoneOffset ? ` (${ev.timezoneOffset})` : ''}
                    </span>
                    <span className="font-mono text-[11px] text-[#0F172A] tabular dark:text-[#E2E8F0]">
                      {ev.rawValue}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </>
      )}
    </section>
  );
}
