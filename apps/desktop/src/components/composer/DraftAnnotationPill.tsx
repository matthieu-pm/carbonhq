import AnnotationPill from "@/components/chat/AnnotationPill";
import { clearAnnotations, editAnnotation, removeAnnotation, type PendingAnnotation } from "@/hooks/useAnnotations";

export default function DraftAnnotationPill({ items, draftKey }: { items: PendingAnnotation[]; draftKey: string | null }) {
  return (
    <AnnotationPill
      preparing={items.some(a => a.preparing)}
      items={items.map((a) => ({
        key: a.id,
        note: a.note,
        target: a.target,
        url: a.url,
        src: a.crop?.preview ?? null,
      }))}
      onClear={() => clearAnnotations(draftKey)}
      onEdit={(id, note) => editAnnotation(draftKey, id, note)}
      onDelete={(id) => removeAnnotation(draftKey, id)}
    />
  );
}
