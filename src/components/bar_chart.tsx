import * as echarts from "echarts/core";
import { BarChart } from "echarts/charts";
import { GridComponent, LegendComponent, TooltipComponent } from "echarts/components";
import { CanvasRenderer, SVGRenderer } from "echarts/renderers";
import ReactEChartsCore from "echarts-for-react/lib/core";
import type { EChartsReactProps } from "echarts-for-react/lib/types";

echarts.use([BarChart, GridComponent, LegendComponent, TooltipComponent, CanvasRenderer, SVGRenderer]);

export default function BarChartView(props: Omit<EChartsReactProps, "echarts">) {
  return <ReactEChartsCore {...props} echarts={echarts} />;
}
