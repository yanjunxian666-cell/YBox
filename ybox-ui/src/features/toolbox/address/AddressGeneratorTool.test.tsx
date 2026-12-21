import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { toast } from "sonner";
import { AddressGeneratorTool } from "./AddressGeneratorTool";
import { addressCountries, formatProfileText, generateAddressProfile } from "./address-generator";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

function seeded(seed: number) {
  return () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("address-generator", () => {
  it("按国家生成对应格式的资料与地址", () => {
    const formats = {
      US: {
        birthday: /^\d{1,2}\/\d{1,2}\/\d{4}$/,
        postal: /^\d{5}$/,
        phone: /^\d{3}-\d{3}-\d{4}$/,
        street: /^\d+ .+ (Street|Avenue|Road|Boulevard|Drive|Lane|Court|Way)$/,
      },
      CN: {
        birthday: /^\d{4}-\d{2}-\d{2}$/,
        postal: /^\d{6}$/,
        phone: /^1\d{2}-\d{4}-\d{4}$/,
        street: /号$/,
      },
      JP: {
        birthday: /^\d{4}-\d{2}-\d{2}$/,
        postal: /^\d{3}-\d{4}$/,
        phone: /^\d{2,3}-\d{4}-\d{4}$/,
        street: /丁目\d+番\d+号$/,
      },
      UK: {
        birthday: /^\d{4}-\d{2}-\d{2}$/,
        postal: /^[A-Z]{1,2}\d[A-Z\d]? \d[A-Z]{2}$/,
        phone: /^\d{3,4} \d{4} \d{4}$/,
        street: /^\d+ .+ (Street|Road|Lane|Avenue|Close|Way|Gardens)$/,
      },
      CA: {
        birthday: /^\d{4}-\d{2}-\d{2}$/,
        postal: /^[A-Z]\d[A-Z] \d[A-Z]\d$/,
        phone: /^\d{3}-\d{3}-\d{4}$/,
        street: /^\d+ .+ (Street|Avenue|Road|Drive|Boulevard|Crescent|Lane)$/,
      },
      AU: {
        birthday: /^\d{2}\/\d{2}\/\d{4}$/,
        postal: /^\d{4}$/,
        phone: /^04\d{2} \d{3} \d{3}$/,
        street: /^\d+ .+ (Street|Road|Avenue|Drive|Parade|Court|Place|Way)$/,
      },
      DE: {
        birthday: /^\d{4}-\d{2}-\d{2}$/,
        postal: /^\d{5}$/,
        phone: /^\d{2,4} \d{7}$/,
        street: /^.+(straße|weg|allee|platz) \d+$/,
      },
      FR: {
        birthday: /^\d{4}-\d{2}-\d{2}$/,
        postal: /^\d{5}$/,
        phone: /^\d{2}( \d{2}){4}$/,
        street: /^\d+ (Rue|Avenue|Boulevard|Place|Impasse) .+$/,
      },
      IT: {
        birthday: /^\d{4}-\d{2}-\d{2}$/,
        postal: /^\d{5}$/,
        phone: /^\d{2,3} \d{4} \d{4}$/,
        street: /^.+ \d+$/,
      },
      ES: {
        birthday: /^\d{4}-\d{2}-\d{2}$/,
        postal: /^\d{5}$/,
        phone: /^\d{2} \d{3} \d{2} \d{2}$/,
        street: /^.+ \d+$/,
      },
      KR: {
        birthday: /^\d{4}-\d{2}-\d{2}$/,
        postal: /^\d{5}$/,
        phone: /^010-\d{4}-\d{4}$/,
        street: /^.+ \d+$/,
      },
      SG: {
        birthday: /^\d{4}-\d{2}-\d{2}$/,
        postal: /^\d{6}$/,
        phone: /^\+65 \d{4} \d{4}$/,
        street: /^\d+ .+ (Road|Avenue|Street|Drive|Lane|Way)$/,
      },
      BR: {
        birthday: /^\d{4}-\d{2}-\d{2}$/,
        postal: /^\d{5}-\d{3}$/,
        phone: /^\(\d{2}\) 9\d{4}-\d{4}$/,
        street: /^(Rua|Avenida|Praça|Alameda) .+, \d+$/,
      },
    } as const;

    for (const country of addressCountries) {
      const random = seeded(7);
      for (let index = 0; index < 40; index += 1) {
        const profile = generateAddressProfile(country, random);
        const rules = formats[country];
        expect(profile.country).toBe(country);
        expect(profile.identity.fullName).not.toBe("");
        expect(profile.identity.chineseName).not.toBe("");
        expect(profile.identity.gender).toMatch(/^(Male|Female)$/);
        expect(profile.identity.birthday).toMatch(rules.birthday);
        expect(profile.address.street).toMatch(rules.street);
        expect(profile.address.postalCode).toMatch(rules.postal);
        expect(profile.address.phone).toMatch(rules.phone);
        expect(profile.address.email).toMatch(/^[a-z]{8,12}@[a-z.-]+$/);
        expect(profile.identity.age).toBeGreaterThanOrEqual(0);
        expect(profile.identity.zodiac).not.toBe("");
        expect(profile.identity.eyeColor).not.toBe("");
        expect(profile.identity.occupation).not.toBe("");
        expect(profile.address.line2).not.toBe("");
        expect(profile.address.timezone).not.toBe("");
        expect(profile.address.countryCode).toBe(country);
        expect(profile.address.fullAddress).toContain(profile.address.street);
        expect(profile.address.fullAddress).toContain(profile.address.line2);
        const text = formatProfileText(profile);
        expect(text).toContain("【基本资料】");
        expect(text).toContain("【地址】");
        expect(text).toContain(profile.identity.fullName);
        expect(text).toContain(profile.address.email);
        expect(text).toContain("地址全称：");
        expect(text).toContain("时区：");
      }
    }
  });
});

describe("AddressGeneratorTool", () => {
  it("展示提示与分组资料，支持复制单项、复制全部和随机重新生成", async () => {
    const user = userEvent.setup();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    vi.spyOn(Math, "random").mockImplementation(seeded(11));
    render(<AddressGeneratorTool />);

    expect(screen.getByText(/请不要用于非法用途/)).toBeInTheDocument();
    expect(screen.getByText(/美国格式：/)).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "基本资料" })).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "地址" })).toBeInTheDocument();
    expect(screen.getByText("全名")).toBeInTheDocument();
    expect(screen.getByText("年龄")).toBeInTheDocument();
    expect(screen.getByText("星座")).toBeInTheDocument();
    expect(screen.getByText("职业")).toBeInTheDocument();
    expect(screen.getByText("州全称")).toBeInTheDocument();
    expect(screen.getByText("补充地址")).toBeInTheDocument();
    expect(screen.getByText("时区")).toBeInTheDocument();
    expect(screen.getByText("地址全称")).toBeInTheDocument();
    const fullName = screen.getByRole("region", { name: "基本资料" }).querySelector("dd")?.textContent ?? "";
    expect(fullName).not.toBe("");

    await user.click(screen.getByRole("button", { name: "复制全名" }));
    expect(writeText).toHaveBeenCalledWith(fullName);
    expect(toast.success).toHaveBeenCalledWith("已复制全名");
    expect(screen.getByRole("button", { name: "复制全名" })).toHaveTextContent("已复制");

    await user.click(screen.getByRole("button", { name: "复制全部" }));
    expect(writeText).toHaveBeenLastCalledWith(expect.stringContaining("【基本资料】"));
    expect(writeText).toHaveBeenLastCalledWith(expect.stringContaining("国家/地区：美国"));
    expect(writeText).toHaveBeenLastCalledWith(expect.stringContaining(`全名：${fullName}`));
    expect(toast.success).toHaveBeenCalledWith("已复制全部信息");
    expect(screen.getByRole("button", { name: "已复制全部" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "重新生成地址" }));
    expect(screen.getByRole("region", { name: "基本资料" }).querySelector("dd")?.textContent).toBe(fullName);
    const addressAfterSection = screen.getByRole("region", { name: "地址" }).textContent;
    expect(addressAfterSection).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "随机" }));
    expect(screen.getByRole("region", { name: "基本资料" }).querySelector("dd")?.textContent).not.toBe(fullName);
  });

  it("切换国家后更新字段名称与资料格式", async () => {
    const user = userEvent.setup();
    vi.spyOn(Math, "random").mockImplementation(seeded(23));
    render(<AddressGeneratorTool />);

    await user.selectOptions(screen.getByRole("combobox", { name: "国家/地区" }), "CN");
    expect(screen.getByText("省")).toBeInTheDocument();
    expect(screen.getByText("省份全称")).toBeInTheDocument();
    expect(screen.queryByText("州全称")).not.toBeInTheDocument();
    const address = screen.getByRole("region", { name: "地址" });
    expect(address.textContent).toMatch(/\d{6}/);
    expect(address.textContent).toMatch(/号/);

    await user.selectOptions(screen.getByRole("combobox", { name: "国家/地区" }), "JP");
    expect(screen.getByText("都道府县")).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "地址" }).textContent).toMatch(/丁目\d+番\d+号/);

    await user.selectOptions(screen.getByRole("combobox", { name: "国家/地区" }), "DE");
    expect(screen.getByText("联邦州")).toBeInTheDocument();
    expect(screen.getByText(/德国格式：/)).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "地址" }).textContent).toMatch(/(straße|weg|allee|platz) \d+/);

    await user.selectOptions(screen.getByRole("combobox", { name: "国家/地区" }), "FR");
    expect(screen.getByText(/法国格式：/)).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "地址" }).textContent).toMatch(/\d+ (Rue|Avenue|Boulevard|Place|Impasse)/);

    await user.selectOptions(screen.getByRole("combobox", { name: "国家/地区" }), "BR");
    expect(screen.getByText(/巴西格式：/)).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "地址" }).textContent).toMatch(/\(\d{2}\) 9\d{4}-\d{4}/);
    expect(screen.getByRole("combobox", { name: "国家/地区" }).querySelectorAll("option")).toHaveLength(13);
  });
});
