type Media = { image_url?: string | null; storage_asset_id?: string | null; images?: string[]; storage_image_ids?: string[] };

export const mediaAssetIds = (patch: Media, current: Media) => {
  // `null` kapağı boşaltır; yalnız gönderilmeyen alan eski değerinde kalır.
  const coverId = patch.storage_asset_id !== undefined ? patch.storage_asset_id : current.storage_asset_id ?? null;
  return { coverId, galleryIds: patch.storage_image_ids ?? current.storage_image_ids ?? [] };
};

/** Güncellemede yazılacak fotoğraf alanları. Kütüphane kaydı olmayan (yalnız adresli) fotoğraflar da korunur. */
export function mediaUpdate(patch: Media, current: Media, urls: Record<string, string>) {
  const { coverId, galleryIds } = mediaAssetIds(patch, current);
  const coverChanged = patch.storage_asset_id !== undefined || patch.image_url !== undefined;
  return {
    storage_asset_id: coverId,
    image_url: coverChanged ? (coverId && urls[coverId]) || patch.image_url || null : current.image_url ?? null,
    storage_image_ids: galleryIds,
    images: patch.storage_image_ids?.length ? galleryIds.map((id) => urls[id]).filter((url): url is string => Boolean(url))
      : patch.images ?? (patch.storage_image_ids ? [] : current.images ?? []),
  };
}
