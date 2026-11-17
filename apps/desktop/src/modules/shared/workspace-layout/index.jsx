import { useEffect, useMemo, useState } from "react";
import { DndContext, PointerSensor, closestCenter, useSensor, useSensors } from "@dnd-kit/core";
import { SortableContext, arrayMove, horizontalListSortingStrategy, useSortable } from "@dnd-kit/sortable";
import { DotsSixVertical } from "@phosphor-icons/react";
import { defineModule } from "../../../platform/modules";
import "./workspace-layout.css";

export const workspaceLayoutModule = defineModule({
  id: "shared.workspace-layout",
  name: "可排序工作台布局",
  scope: "shared",
  capabilities: ["horizontal-sort", "persistent-order", "identity-width"],
});

function normalizeOrder(value, defaultOrder) {
  const incoming = Array.isArray(value) ? value : [];
  const valid = incoming.filter((id, index) => defaultOrder.includes(id) && incoming.indexOf(id) === index);
  return [...valid, ...defaultOrder.filter((id) => !valid.includes(id))];
}

function loadOrder(storageKey, defaultOrder) {
  if (typeof window === "undefined") return defaultOrder;
  try {
    return normalizeOrder(JSON.parse(window.localStorage.getItem(storageKey) || "null"), defaultOrder);
  } catch {
    return defaultOrder;
  }
}

export function createWorkspaceLayout({ modules, defaultOrder, storageKey }) {
  const items = [...(modules || [])];
  const ids = items.map((item) => item.id);
  const order = normalizeOrder(defaultOrder?.length ? defaultOrder : ids, ids);
  if (!storageKey) throw new Error("Workspace layout storageKey is required");
  if (ids.some((id, index) => !id || ids.indexOf(id) !== index)) throw new Error("Workspace module ids must be unique");
  if (items.some((item) => !item.label || !item.width)) throw new Error("Workspace modules require label and width");
  return Object.freeze({
    modules: Object.freeze(items.map((item) => Object.freeze({ ...item }))),
    defaultOrder: Object.freeze(order),
    storageKey,
  });
}

export function SortableWorkspaceModule({ definition, children }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: definition.id });
  return (
    <div
      ref={setNodeRef}
      className={`sortable-workspace-module ${isDragging ? "is-dragging" : ""}`}
      style={{
        transform: transform ? `translate3d(${transform.x}px, ${transform.y}px, 0)` : undefined,
        transition,
      }}
      data-panel-id={definition.id}
      data-panel-width={definition.width}
    >
      <button
        type="button"
        className="sortable-workspace-drag-handle"
        aria-label={`左右拖动${definition.label}`}
        title={`左右拖动${definition.label}`}
        {...attributes}
        {...listeners}
      >
        <DotsSixVertical size={15} weight="bold" />
      </button>
      {children}
    </div>
  );
}

export function SortableWorkspace({
  config,
  modules,
  className = "",
  children,
  onOrderChange,
  sensorDistance = 7,
  style,
  ...props
}) {
  const definitions = useMemo(
    () => Object.fromEntries(config.modules.map((item) => [item.id, item])),
    [config],
  );
  const [order, setOrder] = useState(() => loadOrder(config.storageKey, config.defaultOrder));
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: sensorDistance } }));
  const normalizedOrder = normalizeOrder(order, config.defaultOrder);
  const gridTemplateColumns = normalizedOrder.map((id) => definitions[id].width).join(" ");

  useEffect(() => {
    setOrder((current) => normalizeOrder(current, config.defaultOrder));
  }, [config]);

  useEffect(() => {
    try {
      window.localStorage.setItem(config.storageKey, JSON.stringify(normalizedOrder));
    } catch {
      // The layout still works when browser storage is unavailable.
    }
    onOrderChange?.(normalizedOrder);
  }, [config.storageKey, normalizedOrder.join("|"), onOrderChange]);

  function handleDragEnd({ active, over }) {
    if (!over || active.id === over.id) return;
    setOrder((current) => {
      const currentOrder = normalizeOrder(current, config.defaultOrder);
      const from = currentOrder.indexOf(active.id);
      const to = currentOrder.indexOf(over.id);
      return from < 0 || to < 0 ? currentOrder : arrayMove(currentOrder, from, to);
    });
  }

  return (
    <main
      className={`sortable-workspace ${className}`.trim()}
      style={{ ...style, gridTemplateColumns }}
      data-workspace-storage-key={config.storageKey}
      {...props}
    >
      <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
        <SortableContext items={normalizedOrder} strategy={horizontalListSortingStrategy}>
          {normalizedOrder.map((id) => (
            <SortableWorkspaceModule definition={definitions[id]} key={id}>
              {modules[id]}
            </SortableWorkspaceModule>
          ))}
        </SortableContext>
      </DndContext>
      {children}
    </main>
  );
}
