import { KeyboardSensor, PointerActivationConstraints, PointerSensor } from "@dnd-kit/dom";
import { forwardRef } from "react";
import { GripVertical } from "lucide-react";
import { IconButton } from "./Button.js";

export const panelDragSensors = [
	PointerSensor.configure({
		activationConstraints: () => [new PointerActivationConstraints.Delay({ value: 500, tolerance: 8 })],
		activatorElements: (source) => [source.element],
		preventActivation(event, source) {
			const target = event.target;
			if (!(target instanceof Element) || target.closest("[data-no-panel-drag], [data-card-control]")) return true;
			if (source.handle?.contains(target)) return false;
			// A touch drag starts at the handle so the card body still scrolls.
			return event.pointerType !== "mouse" || !(source.data.wholeCard || target.closest("[data-panel-drag-activator]"));
		},
	}),
	KeyboardSensor,
];

export const PanelDragHandle = forwardRef<HTMLButtonElement, { label: string; className?: string }>(function PanelDragHandle({ label, className }, ref) {
	return (
		<IconButton ref={ref} size="xs" aria-label={label} className={`shrink-0 touch-none cursor-grab active:cursor-grabbing${className ? ` ${className}` : ""}`}>
			<GripVertical size={14} aria-hidden="true" />
		</IconButton>
	);
});
