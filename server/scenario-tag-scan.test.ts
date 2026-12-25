import { describe, expect, test } from "bun:test";
import { firstCompleteTag } from "../scripts/scenario-tag-scan.ts";

describe("scenario tag scanner (brace/quote aware)", () => {
  test("arrow functions inside onPress do not close the tag at =>", () => {
    const button = '<Button label="Submit" tone="primary" onPress={() => submitQuiz()} />';
    const tag = firstCompleteTag(button);
    expect(tag).not.toBeNull();
    expect(tag!.name).toBe("Button");
    expect(tag!.interactive).toBe(true);
    expect(tag!.tag).toBe(button);
    expect(tag!.endIndex).toBe(button.length);
  });

  test("partial arrow-prop tag stays incomplete until the real closing >", () => {
    expect(firstCompleteTag('<Button label="Submit" onPress={() => sub')).toBeNull();
    const complete = '<Button label="Submit" onPress={() => submitQuiz()} />';
    expect(firstCompleteTag(complete)?.name).toBe("Button");
  });

  test("nested objects/arrays in args expressions are balanced", () => {
    const image =
      '<Image id="eiffel" source="image.search" args={{ query: "Eiffel Tower" }} alt="Eiffel Tower" aspect={16 / 9} fit="cover" />';
    const tag = firstCompleteTag(image);
    expect(tag?.name).toBe("Image");
    expect(tag?.interactive).toBe(true);
    expect(tag?.tag).toBe(image);

    const nested =
      '<Button onPress={() => ({ a: { b: [1, 2, { c: 3 }] }, d: () => x() })} label="Nested" />';
    expect(firstCompleteTag(nested)?.tag).toBe(nested);
  });

  test("quoted attribute strings containing >, }, { or => do not close early", () => {
    const quoted = '<Text title="a > b } { => c">Hello</Text>';
    const tag = firstCompleteTag(quoted);
    expect(tag?.name).toBe("Text");
    expect(tag?.interactive).toBe(false);
    expect(tag?.tag).toBe('<Text title="a > b } { => c">');

    const exprString = '<Stat value={"a } > b"} label="Quote" />';
    expect(firstCompleteTag(exprString)?.tag).toBe(exprString);

    const template = "<Text title={`a > ${state.x ? 1 : 2}`}>Hi</Text>";
    expect(firstCompleteTag(template)?.tag).toBe("<Text title={`a > ${state.x ? 1 : 2}`}>");
  });

  test("returns the first completed tag and skips text before it", () => {
    const text = "Intro\n\n<Row columns={2} gap={12}>\n  <Card title=\"A\">";
    const tag = firstCompleteTag(text);
    expect(tag?.name).toBe("Row");
    expect(tag?.interactive).toBe(false);
    expect(tag?.tag).toBe("<Row columns={2} gap={12}>");
  });

  test("incomplete tags return null; malformed < candidates do not block later tags", () => {
    expect(firstCompleteTag("plain markdown only")).toBeNull();
    expect(firstCompleteTag('<Chart id="pace" type="line" source="pace.history" args={{}}')).toBeNull();
    expect(firstCompleteTag('<Box><Text>Hi</Text></Box>')?.name).toBe("Box");
    expect(firstCompleteTag("2 < 3 then <Text>Hi</Text>")?.name).toBe("Text");
  });

  test("self-closing and closing tags are both recognized", () => {
    const self = "<Slider bind=\"bagels\" initial={3} min={1} max={12} label=\"Bagels\" />";
    expect(firstCompleteTag(self)?.name).toBe("Slider");
    expect(firstCompleteTag(self)?.interactive).toBe(true);
    expect(firstCompleteTag("</Card>")?.name).toBe("Card");
  });
});
