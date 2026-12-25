import "../test/install-local-storage-mock";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MediaItem } from "@openreel/core";
import { useProjectStore } from "./project-store";
import { createEmptyProject } from "./project/project-helpers";
import { saveMediaBlob } from "../services/media-storage";

const { uploadMediaToVault, objectStorage, privacy } = vi.hoisted(() => ({
  uploadMediaToVault: vi.fn(),
  objectStorage: { enabled: false },
  privacy: { enabled: false },
}));
vi.mock("../services/media-storage",async original=>({...await original<typeof import("../services/media-storage")>(),saveMediaBlob:vi.fn(async()=>{})}));
vi.mock("../services/media-vault", () => ({ uploadMediaToVault: (...args: unknown[]) => uploadMediaToVault(...args) }));
vi.mock("../services/object-storage-mode", () => ({ isObjectStorageMediaEnabled: () => objectStorage.enabled }));
vi.mock("../services/privacy-mode", async (original) => {
  const mod = await original<typeof import("../services/privacy-mode")>();
  return { ...mod, isPrivacyMode: () => privacy.enabled };
});
const source:MediaItem={id:"generated",name:"Pending.png",type:"image",blob:null,fileHandle:null,thumbnailUrl:null,waveformData:null,isPlaceholder:true,isPending:true,kieaiTaskId:"task",
  metadata:{duration:0,width:0,height:0,frameRate:0,codec:"",sampleRate:0,channels:0,fileSize:0}};
beforeEach(()=>{
  vi.clearAllMocks();
  uploadMediaToVault.mockReset();
  objectStorage.enabled = false;
  privacy.enabled = false;
  const project=createEmptyProject("Generated image");
  useProjectStore.getState().loadProject({...project,mediaLibrary:{items:[source]}});
});
afterEach(()=>{vi.unstubAllGlobals();});
describe("generated image ownership",()=>{
  it.each(["new session","manual replacement"])("drops decoded output after %s and releases its bitmap",async change=>{
    let finish!:(bitmap:ImageBitmap)=>void;
    vi.stubGlobal("createImageBitmap",vi.fn(()=>new Promise<ImageBitmap>(resolve=>{finish=resolve;})));
    const result=useProjectStore.getState().replacePlaceholderMedia(source.id,new Blob(["image"],{type:"image/png"}),"Generated.png");
    if(change==="new session") useProjectStore.getState().loadProject({...useProjectStore.getState().project,name:"Reloaded current project"});
    else {
      const current=useProjectStore.getState().project;
      useProjectStore.setState({project:{...current,mediaLibrary:{items:[{...source,blob:new File(["manual"],"Manual.png"),isPlaceholder:false,name:"Manual.png"}]}}});
    }
    const expected=useProjectStore.getState().project,close=vi.fn();
    finish({width:100,height:100,close} as unknown as ImageBitmap);
    await result;
    expect(useProjectStore.getState().project).toBe(expected);expect(close).toHaveBeenCalledOnce();
    expect(saveMediaBlob).not.toHaveBeenCalled();
  });

  const generatedImage = () => {
    vi.stubGlobal("createImageBitmap", vi.fn(async () => ({ width: 64, height: 48, close: vi.fn() } as unknown as ImageBitmap)));
  };

  it("uploads generated images to object storage and clears the local blob", async () => {
    objectStorage.enabled = true;
    generatedImage();
    uploadMediaToVault.mockResolvedValueOnce({
      kind: "remote",
      key: "media/generated",
      url: "/v1/media/media/generated",
      version: 1,
      size: 5,
      type: "image/png",
      name: "Generated.png",
    });

    const result = await useProjectStore.getState().replacePlaceholderMedia(source.id, new Blob(["image"], { type: "image/png" }), "Generated.png");

    expect(result).toBe(true);
    const item = useProjectStore.getState().project.mediaLibrary.items[0];
    expect(item.blob).toBeNull();
    expect(item.remoteSource).toMatchObject({ key: "media/generated", version: 1 });
    expect(item.thumbnailUrl).toMatch(/^data:/);
    expect(saveMediaBlob).not.toHaveBeenCalled();
  });

  it("fails the generated image in privacy mode when the upload fails", async () => {
    objectStorage.enabled = true;
    privacy.enabled = true;
    generatedImage();
    uploadMediaToVault.mockRejectedValueOnce(new Error("vault down"));
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});

    await expect(useProjectStore.getState().replacePlaceholderMedia(source.id, new Blob(["image"], { type: "image/png" }), "Generated.png")).rejects.toThrow("vault down");

    const item = useProjectStore.getState().project.mediaLibrary.items[0];
    expect(item.isPlaceholder).toBe(true);
    expect(saveMediaBlob).not.toHaveBeenCalled();
    consoleError.mockRestore();
  });

  it("keeps generated images local when upload fails outside privacy mode", async () => {
    objectStorage.enabled = true;
    generatedImage();
    uploadMediaToVault.mockRejectedValueOnce(new Error("vault down"));
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const consoleWarn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const result = await useProjectStore.getState().replacePlaceholderMedia(source.id, new Blob(["image"], { type: "image/png" }), "Generated.png");

    expect(result).toBe(true);
    const item = useProjectStore.getState().project.mediaLibrary.items[0];
    expect(item.blob).toBeInstanceOf(File);
    expect(item.remoteSource).toBeUndefined();
    expect(saveMediaBlob).toHaveBeenCalledOnce();
    consoleError.mockRestore();
    consoleWarn.mockRestore();
  });
});
