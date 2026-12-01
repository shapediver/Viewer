import {Box} from "@shapediver/viewer.shared.math";
import {
	type IAnchorDataImage,
	type IAnchorDataText,
	type IHTMLElementAnchorData,
	type IHTMLElementAnchorUpdateProperties,
	type SceneNodeChangeKind,
} from "@shapediver/viewer.shared.types";
import {vec3} from "gl-matrix";
import {AbstractTreeNodeData} from "../AbstractTreeNodeData";

export abstract class HTMLElementAnchorData
	extends AbstractTreeNodeData
	implements IHTMLElementAnchorData
{
	// #region Properties (9)

	protected internalHtmlElement: HTMLDivElement;
	private readonly _viewerHtmlElement: {
		[key: string]: HTMLDivElement;
	} = {};

	private _data: IAnchorDataImage | IAnchorDataText | any;
	private _format: "text" | "image" | "custom";
	private _hideable: boolean = true;
	private _intersectionTarget?: Box | string | string[];
	private _location: vec3;
	private _viewports: string[] = [];

	// #endregion Properties (9)

	// #region Constructors (1)

	/**
	 * Creates a custom data node.
	 *
	 * @param _data the data as key- value pairs
	 * @param id the id
	 */
	constructor(properties: {
		location: vec3;
		data: IAnchorDataImage | IAnchorDataText | any;
		format: "text" | "image" | "custom";
		hideable?: boolean;
		viewports?: string[];
		intersectionTarget?: Box | string | string[];
		id?: string;
		version?: string;
	}) {
		super(properties.id, properties.version);

		this._location = properties.location;
		this._data = properties.data;
		this._format = properties.format;
		this._hideable =
			properties.hideable === undefined ? true : properties.hideable;
		this._viewports = properties.viewports || [];
		this._intersectionTarget = properties.intersectionTarget;

		this.internalHtmlElement = <HTMLDivElement>(
			document.createElement("div")
		);
		this.internalHtmlElement.classList.add("sdv-anchor-inner-container");
	}

	// #endregion Constructors (1)

	// #region Public Accessors (12)

	/** @internal An anchor is not drawn by WebGL: no change kind. */
	public get changeKind(): SceneNodeChangeKind | undefined {
		return undefined;
	}

	public get data(): IAnchorDataImage | IAnchorDataText | any {
		return this._data;
	}

	public set data(value: IAnchorDataImage | IAnchorDataText | any) {
		this._data = value;
	}

	public get format(): "text" | "image" | "custom" {
		return this._format;
	}

	public set format(value: "text" | "image" | "custom") {
		this._format = value;
	}

	public get hideable(): boolean {
		return this._hideable;
	}

	public set hideable(value: boolean) {
		this._hideable = value;
	}

	public get intersectionTarget(): Box | string | string[] | undefined {
		return this._intersectionTarget;
	}

	public set intersectionTarget(value: Box | string | string[] | undefined) {
		this._intersectionTarget = value;
	}

	public get location(): vec3 {
		return this._location;
	}

	public set location(value: vec3) {
		this._location = value;
	}

	public get viewports(): string[] {
		return this._viewports;
	}

	public set viewports(value: string[]) {
		this._viewports = value;
	}

	// #endregion Public Accessors (12)

	// #region Public Methods (3)

	public createViewerHtmlElement(viewer: string): HTMLDivElement | null {
		if (this._viewerHtmlElement[viewer])
			return this._viewerHtmlElement[viewer];
		if (this.viewports.includes(viewer) || this.viewports.length === 0) {
			this._viewerHtmlElement[viewer] = <HTMLDivElement>(
				this.internalHtmlElement.cloneNode(true)
			);
			this.create({
				anchor: this,
				parent: this._viewerHtmlElement[viewer],
			});
			return this._viewerHtmlElement[viewer];
		}
		return null;
	}

	public getViewerHtmlElement(viewer: string): HTMLDivElement | null {
		if (this._viewerHtmlElement[viewer])
			return this._viewerHtmlElement[viewer];
		return null;
	}

	public abstract create(properties: {
		anchor: IHTMLElementAnchorData;
		parent: HTMLDivElement;
	}): void;

	public update(properties: IHTMLElementAnchorUpdateProperties) {
		properties.htmlElement.style.display = "";
		if (
			(this.hideable && properties.hidden) ||
			properties.visible === false
		)
			properties.htmlElement.style.display = "none";

		let x, y;

		if (this.data.position && this.data.position.horizontal === "right") {
			x = properties.container[0] - properties.htmlElement.offsetWidth;
		} else if (
			this.data.position &&
			this.data.position.horizontal === "left"
		) {
			x = properties.container[0];
		} else {
			x =
				properties.container[0] -
				properties.htmlElement.offsetWidth / 2;
		}

		if (this.data.position && this.data.position.vertical === "bottom") {
			y = properties.container[1] - properties.htmlElement.offsetHeight;
		} else if (
			this.data.position &&
			this.data.position.vertical === "top"
		) {
			y = properties.container[1];
		} else {
			y =
				properties.container[1] -
				properties.htmlElement.offsetHeight / 2;
		}

		x = x / properties.scale[0];
		y = y / properties.scale[1];

		properties.htmlElement.style.left = x + "px";
		properties.htmlElement.style.top = y + "px";
	}

	// #endregion Public Methods (3)

	// #region Public Abstract Methods (1)

	/**
	 * Clones the scene graph data.
	 */
	public abstract clone(): IHTMLElementAnchorData;

	// #endregion Public Abstract Methods (1)
}

export class HTMLElementAnchorTextData extends HTMLElementAnchorData {
	// #region Constructors (1)

	constructor(properties: {
		location: vec3;
		data: IAnchorDataText;
		hideable?: boolean;
		viewports?: string[];
		intersectionTarget?: Box | string | string[];
		id?: string;
		version?: string;
	}) {
		super({
			location: properties.location,
			data: properties.data,
			format: "text",
			hideable: properties.hideable,
			viewports: properties.viewports,
			intersectionTarget: properties.intersectionTarget,
			id: properties.id,
			version: properties.version,
		});
	}

	// #endregion Constructors (1)

	// #region Public Methods (1)

	public clone(): HTMLElementAnchorTextData {
		return new HTMLElementAnchorTextData({
			location: this.location,
			data: this.data,
			hideable: this.hideable,
			viewports: this.viewports,
			intersectionTarget: this.intersectionTarget,
			id: this.id,
			version: this.version,
		});
	}

	// #endregion Public Methods (1)

	// #region Private Methods (1)

	public create(properties: {
		anchor: HTMLElementAnchorData;
		parent: HTMLDivElement;
	}) {
		const span = document.createElement("span");
		span.classList.add("sdv-anchor-text");
		span.style.color = properties.anchor.data.color?.toString();
		span.textContent = properties.anchor.data.text;
		properties.parent.appendChild(span);

		if (
			properties.anchor.data.textAlign &&
			(properties.anchor.data.textAlign === "right" ||
				properties.anchor.data.textAlign === "center")
		) {
			span.style.textAlign = properties.anchor.data.textAlign;
		} else {
			span.style.textAlign = "left";
		}
	}

	// #endregion Private Methods (1)
}

export class HTMLElementAnchorImageData extends HTMLElementAnchorData {
	// #region Constructors (1)

	constructor(properties: {
		location: vec3;
		data: IAnchorDataImage;
		hideable?: boolean;
		viewports?: string[];
		intersectionTarget?: Box | string | string[];
		id?: string;
		version?: string;
	}) {
		super({
			location: properties.location,
			data: properties.data,
			format: "image",
			hideable: properties.hideable,
			viewports: properties.viewports,
			intersectionTarget: properties.intersectionTarget,
			id: properties.id,
			version: properties.version,
		});
	}

	// #endregion Constructors (1)

	// #region Public Methods (1)

	public clone(): HTMLElementAnchorImageData {
		return new HTMLElementAnchorImageData({
			location: this.location,
			data: this.data,
			hideable: this.hideable,
			viewports: this.viewports,
			intersectionTarget: this.intersectionTarget,
			id: this.id,
			version: this.version,
		});
	}

	// #endregion Public Methods (1)

	// #region Private Methods (1)

	public create(properties: {
		anchor: HTMLElementAnchorData;
		parent: HTMLDivElement;
	}) {
		const img = document.createElement("img");
		img.classList.add("sdv-anchor-image");
		properties.parent.appendChild(img);
		img.src = properties.anchor.data.src;
		if (properties.anchor.data.height)
			img.height = properties.anchor.data.height;
		if (properties.anchor.data.width)
			img.width = properties.anchor.data.width;
		if (properties.anchor.data.alt) img.alt = properties.anchor.data.alt;
	}

	// #endregion Private Methods (1)
}

export class HTMLElementAnchorCustomData extends HTMLElementAnchorData {
	// #region Properties (1)

	private readonly _create: (properties: {
		anchor: HTMLElementAnchorData;
		parent: HTMLDivElement;
	}) => void;
	private readonly _update: (
		properties: IHTMLElementAnchorUpdateProperties,
	) => void;

	// #endregion Properties (1)

	// #region Constructors (1)

	constructor(properties: {
		location: vec3;
		data: any;
		hideable?: boolean;
		viewports?: string[];
		intersectionTarget?: Box | string | string[];
		id?: string;
		version?: string;
		create: (properties: {
			anchor: HTMLElementAnchorData;
			parent: HTMLDivElement;
		}) => void;
		update: (properties: IHTMLElementAnchorUpdateProperties) => void;
	}) {
		super({
			location: properties.location,
			data: properties.data,
			format: "custom",
			hideable: properties.hideable,
			viewports: properties.viewports,
			intersectionTarget: properties.intersectionTarget,
			id: properties.id,
			version: properties.version,
		});

		this._create = properties.create;
		this._update = properties.update;
	}

	// #endregion Constructors (1)

	public create(properties: {
		anchor: HTMLElementAnchorData;
		parent: HTMLDivElement;
	}) {
		this._create(properties);
	}

	public update(properties: IHTMLElementAnchorUpdateProperties) {
		this._update(properties);
	}

	// #region Public Methods (1)

	public clone(): HTMLElementAnchorCustomData {
		return new HTMLElementAnchorCustomData({
			location: this.location,
			data: this.data,
			hideable: this.hideable,
			viewports: this.viewports,
			intersectionTarget: this.intersectionTarget,
			id: this.id,
			version: this.version,
			create: this._create,
			update: this._update,
		});
	}

	// #endregion Public Methods (1)
}
