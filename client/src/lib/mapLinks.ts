/**
 * H3 — liens universels vers les apps de cartographie. Une PWA ne peut pas
 * énumérer les apps installées : on propose un menu fixe de liens universels,
 * l'app native s'ouvre si elle est installée, sinon le repli web du service.
 */

export interface MapLinks {
    googleMaps: string;
    applePlans: string;
    waze: string;
}

export const buildMapLinks = (address: string): MapLinks => {
    const q = encodeURIComponent(address.trim());
    return {
        googleMaps: `https://www.google.com/maps/search/?api=1&query=${q}`,
        applePlans: `https://maps.apple.com/?q=${q}`,
        waze: `https://www.waze.com/ul?q=${q}`,
    };
};
