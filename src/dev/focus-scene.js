// Keep original indices and population through pose, scale and depth calculation.
// Only the final paint list is filtered. Its glyph offsets remain valid.
export function focusScene(frame, scene) {
  const objects = frame.objects.filter(({ id }) => {
    if (id.startsWith("school:")) return scene?.id === "school-follow";
    if (!scene) return true;
    const match = /^(?:individual|forage-debris):(\d+):/.exec(id);
    return !match || scene.subjects.includes(Number(match[1]));
  });
  return { ...frame, objects };
}
