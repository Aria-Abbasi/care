// Only persisted source fields determine which completion path is valid.
type Source = {
  category: string | null;
  itemType?: string | null;
  medicationId: string | null;
  vitalType: string | null;
};

export function isDrugSource(source: Source) {
  return Boolean(source.medicationId || source.itemType === "medication" ||
    source.category === "medication" || source.category === "دارویی");
}

export function measurementType(source: Source) {
  if ([source.vitalType, source.itemType, source.category].some(t => t === "dvt_care" || t === "dvt_timer"))
    return "dvt_timer";
  return source.vitalType || null;
}
