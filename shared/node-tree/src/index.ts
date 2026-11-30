import {
	type ITransformation,
	type ITree,
	type ITreeNode,
	type ITreeNodeData,
} from "@shapediver/viewer.shared.types";
import {AbstractTreeNodeData} from "./implementation/AbstractTreeNodeData";
import {
	changedChildrenSince,
	changedKindsSince,
	changeKindsOfBits,
	dataChangeKind,
	noteNodeChange,
	SCENE_NODE_CHANGE_KIND_INDEX,
	SCENE_NODE_CHANGE_KINDS,
} from "./implementation/changeKinds";
import {AnimationData} from "./implementation/data/AnimationData";
import {ChunkData} from "./implementation/data/ChunkData";
import {CustomData} from "./implementation/data/CustomData";
import {
	AttributeData,
	GeometryData,
	PrimitiveData,
} from "./implementation/data/GeometryData";
import {
	HTMLElementAnchorCustomData,
	HTMLElementAnchorData,
	HTMLElementAnchorImageData,
	HTMLElementAnchorTextData,
} from "./implementation/data/HTMLElementAnchorData";
import {InstanceData} from "./implementation/data/InstanceData";
import {AbstractMaterialData} from "./implementation/material/AbstractMaterialData";
import {MapData} from "./implementation/material/MapData";
import {MaterialBasicLineData} from "./implementation/material/MaterialBasicLineData";
import {MaterialGemData} from "./implementation/material/MaterialGemData";
import {MaterialLambertData} from "./implementation/material/MaterialLambertData";
import {MaterialMultiPointData} from "./implementation/material/MaterialMultiPointData";
import {MaterialPhongData} from "./implementation/material/MaterialPhongData";
import {MaterialPointData} from "./implementation/material/MaterialPointData";
import {MaterialShadowData} from "./implementation/material/MaterialShadowData";
import {MaterialSpecularGlossinessData} from "./implementation/material/MaterialSpecularGlossinessData";
import {MaterialStandardData} from "./implementation/material/MaterialStandardData";
import {MaterialUnlitData} from "./implementation/material/MaterialUnlitData";
import {MaterialVariantsData} from "./implementation/material/MaterialVariantsData";
import {
	SDTFAttributeData,
	SDTFAttributesData,
} from "./implementation/sdtf/SDTFAttributesData";
import {SDTFItemData} from "./implementation/sdtf/SDTFItemData";
import {SDTFOverviewData} from "./implementation/sdtf/SDTFOverviewData";
import {Tree} from "./implementation/Tree";
import {TreeNode} from "./implementation/TreeNode";
import {
	type ITreeNodeIndexEntry,
	TreeNodeIndex,
} from "./implementation/TreeNodeIndex";
import {
	currentEditCount,
	currentSerial,
	markEdit,
	markTreeRead,
	nextRevision,
	nextSerial,
} from "./implementation/version";

export {
	AbstractMaterialData,
	AbstractTreeNodeData,
	AnimationData,
	AttributeData,
	ChunkData,
	CustomData,
	GeometryData,
	HTMLElementAnchorCustomData,
	HTMLElementAnchorData,
	HTMLElementAnchorImageData,
	HTMLElementAnchorTextData,
	InstanceData,
	MapData,
	MaterialBasicLineData,
	MaterialGemData,
	MaterialLambertData,
	MaterialMultiPointData,
	MaterialPhongData,
	MaterialPointData,
	MaterialShadowData,
	MaterialSpecularGlossinessData,
	MaterialStandardData,
	MaterialUnlitData,
	MaterialVariantsData,
	PrimitiveData,
	SDTFAttributeData,
	SDTFAttributesData,
	SDTFItemData,
	SDTFOverviewData,
	Tree,
	TreeNode,
	TreeNodeIndex,
};
// Internal: the scene tree's change clock and the change kinds of its nodes.
export {
	changedChildrenSince,
	changedKindsSince,
	changeKindsOfBits,
	currentEditCount,
	currentSerial,
	dataChangeKind,
	markEdit,
	markTreeRead,
	nextRevision,
	nextSerial,
	noteNodeChange,
	SCENE_NODE_CHANGE_KIND_INDEX,
	SCENE_NODE_CHANGE_KINDS,
};
export type {
	ITransformation,
	ITree,
	ITreeNode,
	ITreeNodeData,
	ITreeNodeIndexEntry,
};
