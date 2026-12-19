// Text of the status line under the spinner (main.js). It names the likely cause and, where the channel also
// has the other transport, points to Prefer multicast in the ▶ menu: the app never switches transport itself.
const IGMP_HINT = 'No multicast stream received — check router IGMP settings';
const RELAY_HINT = 'TV relay service not running — restart the app';
const NO_AV_HINT = 'Channel not sending picture or sound — trying again';

// `d` is the player's retry / no-multicast / no-av detail: { retries, reason, noMulticast, noAv, transport,
// otherTransport }.
// Returns null while a message would only be noise (the first retry).
export function retryText(d) {
  if (d.reason === 'relay unavailable') return RELAY_HINT;
  if (d.noMulticast) return d.otherTransport ? IGMP_HINT + ', or turn off Prefer multicast (▶ menu)' : IGMP_HINT;
  if (d.noAv) return NO_AV_HINT;
  if (!(d.retries >= 2)) return null;
  if (d.transport === 'hls' && d.otherTransport) {
    return `HLS stream keeps failing (attempt ${d.retries}) — try Prefer multicast (▶ menu)`;
  }
  return `Reconnecting… (attempt ${d.retries})`;
}
