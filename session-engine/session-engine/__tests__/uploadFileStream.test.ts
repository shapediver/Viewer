import {FileApi, UtilsApi} from "@shapediver/sdk.geometry-api-sdk-v2";
import {FileUploadManager} from "../src/implementation/managers/FileUploadManager";

const parameterId = "param-1";
const fileId = "11111111-1111-4111-8111-111111111111";
const href = "https://upload.example/slot";
const headers = {contentType: "model/gltf-binary"};

describe("FileUploadManager.uploadFileStream", () => {
	let arrayBuffer: jest.SpiedFunction<Blob["arrayBuffer"]>;

	beforeEach(() => {
		arrayBuffer = jest
			.spyOn(Blob.prototype, "arrayBuffer")
			.mockRejectedValue(new Error("arrayBuffer must not be called"));
		jest.spyOn(Response.prototype, "arrayBuffer").mockRejectedValue(
			new Error("arrayBuffer must not be called"),
		);
		jest.spyOn(FileApi.prototype, "uploadFile").mockResolvedValue({
			version: "2",
			asset: {
				file: {
					[parameterId]: {
						id: fileId,
						href,
						headers,
					},
				},
			},
		});
	});

	afterEach(() => {
		jest.restoreAllMocks();
	});

	it("passes the ReadableStream to uploadAsset and does not buffer it", async () => {
		const uploadAsset = jest
			.spyOn(UtilsApi.prototype, "uploadAsset")
			.mockResolvedValue(new Response(null, {status: 200}));
		const stream = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(new Uint8Array([1, 2, 3, 4, 5]));
				controller.close();
			},
		});
		const manager = new FileUploadManager({
			sessionId: "session-1",
			sdkConfig: {},
			utilsManager: {
				checkAvailability() {
					return undefined;
				},
				async handleError(error: unknown) {
					throw error;
				},
			},
		} as never);

		const id = await manager.uploadFileStream(parameterId, {
			stream,
			size: 5,
			format: "model/gltf-binary",
		});

		expect(id).toBe(fileId);
		expect(uploadAsset).toHaveBeenCalledTimes(1);
		const [uploadHref, uploadBody, uploadHeaders, uploadInit] =
			uploadAsset.mock.calls[0];
		expect(uploadHref).toBe(href);
		expect(uploadBody).toBe(stream);
		expect(uploadHeaders).toEqual(headers);
		expect(uploadInit).toEqual({duplex: "half"});
		expect(arrayBuffer).not.toHaveBeenCalled();
	});
});
