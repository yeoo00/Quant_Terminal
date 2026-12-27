#!/usr/bin/env python3
"""
跨市场量化决策核心引擎 v5.1（无污染正交架构 · 两段式空仓止损 · 紧凑高效版）
核心升级（融合 v4.6 工程/平滑优点 + 修复 v5.0 瑕疵 + 优化空仓止损算法）：
  1. 坚持严格样本内正交选因子（仅用样本内严格正交筛选 + 19年长样本双盲验证，零测试集污染、零未来函数）：
     - A股 (510300 · 6维正交 M3_china_macro)：rmb_dev, if_basis, vol_ratio, cn_us_sprd, cn_m1_chg, sox_spx
     - 美股 (NDX · 7维正交 C3_allstar)：spy_rsp_lt, cu_au, real10, net_liq, us_m2_acc, move, vix_dev
     - 黄金 (GC=F · 6维正交)：iwm_spy_inv, us_m2, gdx_gld, real10, net_liq, crack_z
     - 原油 (WTI · 8维正交)：sox_spx, xop_oil, diesel_crack, nfci, net_liq, rbob_crack, dxy, us_m2
  2. 优化空仓止损算法（顶底对称 · 两段式追踪止损 + 冷却/得分确认空仓解锁）：
     - 一级预警减半（软止损）：收盘首次击穿波动自适应止损线 wave_peak×(1 - clip(0.75×Vol60, 12%, 25%)) 时先减半至 50%，避免 2025-04 式单日恐慌闪崩次日 V 反踏空；
     - 二级确认清仓（硬止损）：连续 3 日收盘有效跌破止损线，或单日深破极端止损线（1.35×止损幅，上限 32%），当日彻底清仓至 0% 进入空仓止损锁定；
     - 空仓安全解锁（防二次接飞刀）：须同时满足 ≥5 个交易日冷却期 + 周末收盘重新站上 MA20 + 宏观综合分 ≥50，才解除锁定恢复仓位并重置波段高点；
     - 完整向前端输出 stop_state (0正常/1一级减半/2二级空仓锁定) 与 stop_px，清晰区分“信号空仓”与“止损空仓”。
  3. 融合 v4.6 工程优点并修复 v5.0 瑕疵：
     - 补回海外 CSV 读取 .sort_index() 防乱序保护；
     - 分位/仓位整数序列化 + 紧凑 JSON，大幅缩减离线包体积与网络传输；
     - 回测统计循环改为 NumPy 数组遍历，显著提升启动与刷新计算速度；
     - 内置四标的实盘针对性注意事项（guidance），辅助用户结合辅盘指标应对结构性行情。
"""

from __future__ import annotations

from pathlib import Path
from typing import Any, Dict, List, Tuple

import numpy as np
import pandas as pd

SECTORS = ["XLK", "XLF", "XLE", "XLV", "XLI", "XLP", "XLU", "XLY"]

OBS_DESCS = {
    # A股核心 + 辅盘
    "rmb_dev": "反映离岸人民币(USDCNH)相对60日均线的偏离度（海外T-1严格对齐）。<0%代表人民币强于近60日均值（升值方向），通常伴随北向/离岸资金回流与人民币资产风险溢价下降。",
    "if_basis": "反映沪深300股指期货主力合约相对现货的升贴水幅度（期指/现货-1）。深度贴水(<0%)代表悲观情绪释放或对冲盘拥挤，常对应A股中短期情绪底部与后续正超额收益。",
    "us_m2": "美国广义货币供应量 M2 的60日同比扩张幅度（严格施加55天真实发布滞后）。>0%代表全球美元基础货币与名义购买力处于扩张周期，利好跨市场风险资产与大宗商品。",
    "vol_ratio": "反映沪深300当前成交额相对过去20日均额的放缩倍数。量比>1.0代表增量资金主动进场、交投活跃度回升，是A股趋势确认的核心微观结构信号。",
    "cn_us_sprd": "中美10年期国债利差（中债登10Y - 美债DGS10，均严格施加T-1发布滞后）的60日变动。>0代表中美利差走阔（外资利差吸引力回升、资本外流与估值压制缓解），与人民币汇率形成跨境资金双锚。",
    "cn_m1_chg": "中国狭义货币 M1 同比增速（央行/新浪官方数据，严格施加+45自然日发布滞后）的60日边际变动。>0代表国内企业活期存款与实体交易活跃度边际改善，是A股盈利周期与广义信用的领先宏观指标。",
    "nfci": "芝加哥联储全国金融状况指数（严格滞后5天公布），综合衡量货币、债券与银行体系松紧。60日变动<0代表全球美元金融条件边际宽松，利好新兴权益与顺周期资产。",
    "net_liq": "美联储净流动性 = 总资产(WALCL) - 财政部TGA账户(WTREGEN) - 逆回购(RRPONTSYD)，反映美元体系实际注入金融市场的增量基础货币。60日扩张意味着全球美元资金池扩大。",
    "cn_vol_cool_ref": "沪深300近20日实现波动率相对60日实现波动率的比值偏离（Vol20/Vol60 - 1，不计入综合分）。【人工判断用法】<0%代表A股短期恐慌与剧烈洗盘正在收敛回归稳态；注意政策急涨初期（如2024年9月）波动率也会阶段性放大，故保留为辅盘节奏参考，避免卡门踏空急涨主升段。",
    "cn_ebs": "A股股债利差 = 沪深300盈利收益率(1/PE) - 10Y中国国债收益率（不计入综合分）。【人工判断用法】衡量A股中长期估值性价比：>5.5%处于历史极度便宜区间，适合在主模型发出信号时敢于按纪律拿满仓；<3.0%说明估值偏贵，遇主模型减仓信号应更果断止盈。",
    "margin_mom": "上交所融资融券余额相对20日均线的偏离度（不计入综合分，滞后1日公布）。【人工判断用法】观察A股场内杠杆情绪：主模型多头期间若两融持续>0%放量上行，说明内资风险偏好共振；若指数急涨但两融掉头转负，需警惕短线获利盘兑现。",
    "hs300_style_ref": "中证1000相对沪深300偏离60日均线（正交不计分参考）。【人工判断用法】<0%说明资金向沪深300蓝筹集中，若主模型看多且本指标<0%，510300右侧趋势胜率更高；若>0%说明资金偏向小微盘，可降低大盘仓位预期。",
    "fdr007_ref": "银行间存款类机构7天质押式回购利率(FDR007)偏离60日均线（正交不计分参考）。【人工判断用法】衡量国内银行间资金松紧：<0%为资金面宽松。注意2022后国内宽货币未必直接传导为宽信用，仅作辅助背景，不宜单凭利率低位抄底。",
    # 纳指核心 + 辅盘
    "spy_rsp_lt": "市值加权标普(SPY)相对等权标普(RSP)的60日强弱（市场广度健康度视角）。<0%代表标普等权成分股跑赢少数权重巨头、上涨广度由全市场健康扩散而非脆弱抱团，与宏观流动性维度形成高正交互补。",
    "cu_au": "COMEX精炼铜(COPPER)相对现货黄金(GOLD)的60日强弱（铜金比动量）。>0%代表全球实体经济增长预期与工业景气强于纯避险情绪，是跨周期胜率稳健的全球增长锚。",
    "us_m2_acc": "美国广义货币 M2 60日增速的二阶加速度（M2 60日涨幅相对60日前的边际变化，严格施加55天真实发布滞后）。>0%代表美元货币扩张边际加速，能精准捕捉放水拐点与QE退坡预警，有效消除一阶增速长期单调钝化。",
    "vix_dev": "标普500恐慌指数(VIX)相对60日均线的偏离度。<0%代表股市隐含波动率处于收敛回落区间、风险溢价下降，较单一尾部倒挂指标更稳定捕捉美股低波慢牛趋势。",
    "eem_spy": "反映新兴市场(EEM)相对标普500(SPY)的60日强弱。>0%代表全球美元流动性外溢、风险偏好处于全面扩张阶段，有利于纳斯达克等长久期科技成长股。",
    "eem_spy_ref": "新兴市场(EEM)相对标普500(SPY)的60日强弱（不计入综合分）。【人工判断用法】>0%代表全球美元流动性外溢、非美资产与美股共振走强；若纳指主模型看多但本指标持续深负，说明涨势高度集中于美国本土，需防范全球流动性收缩扰动。",
    "iwm_spy": "反映罗素2000小盘股(IWM)相对标普500(SPY)的60日强弱。>0%代表风险偏好从少数权重向全市场中小企业扩散，反映宽信用与高风险容忍度环境。",
    "real10": "反映10年期美债实际利率(TIPS收益率，严格施加FRED H.15 T-1滞后)60日变动。在纳指框架中，<+0.20%说明无风险实际贴现率平稳未急升，利好长久期成长估值；在黄金框架中联合美元动量<0，直接降低持有无息黄金的机会成本。",
    "move": "美林期权波动率预期指数(MOVE，债市VIX)相对60日均线的偏离度。<0%代表美债利率波动收敛、全球无风险定价锚稳定，为科技估值提供顺风环境。",
    "vix_term": "反映短期恐慌指数(VIX)与3个月波动率预期(VIX3M)的比值（联合板块广度≤35%）。正常呈近低远高；出现倒挂(≥0.95)或广度超卖往往对应恐慌极值与中线买点。",
    "vix_term_ref": "短期恐慌指数(VIX)与3个月波动率预期(VIX3M)的比值（不计入综合分）。【人工判断用法】<1.0代表期权期限结构处于正常正向(Contango)稳态；一旦倒挂突破≥1.0，说明短端恐慌情绪极度集中，常对应剧烈洗盘或恐慌底附近，切忌在倒挂极值区情绪化杀跌。",
    "hyg_ief_ref": "美国高收益企业债(HYG)相对中期美债(IEF)的60日强弱（不计入综合分）。【人工判断用法】>0%代表企业信用利差收窄、信用市场风险偏好健康；若纳指或原油高位运行但本指标显著转负走弱，往往提前预警企业信用收缩与周期见顶风险。",
    "spy_rsp": "市值加权标普(SPY)相对等权标普(RSP)的60日强弱（不计入综合分）。【人工判断用法】专门识别少数权重抱团拉升行情，辅助研判市场广度结构。",
    "spy_rsp_ref": "市值加权标普(SPY)相对等权标普(RSP)的60日强弱（不计入综合分）。【人工判断用法】<0%代表标普等权传统与周期行业跑赢少数科技权重，反映实体经济广谱需求景气，有助于交叉验证原油工业需求的真实性。",
    "ndx_spx": "纳斯达克100相对标普500的60日超额强弱（不计入综合分）。【人工判断用法】纯粹观察美国本土科技是否独立领涨：若宏观广度偏弱但NDX/SPX持续>0%且稳居MA60上方，说明科技巨头处于独立抱团强趋势；若同步转负，说明抱团瓦解，坚决严守纪律。",
    "vix_level": "标普500恐慌指数VIX绝对值（不计入综合分）。【人工判断用法】VIX<20属低波慢牛稳态；一旦VIX从低位快速刺破22~25并伴随跌破MA60，需高度警惕波动率 regime 切换。",
    "xop_oil_ref": "美国油气开采股(XOP)相对WTI原油60日强弱（正交不计分参考）。【人工判断用法】≤0%说明能源通胀对科技与消费利润的挤压缓解；若原油暴涨且本指标飙升，需警惕滞胀环境压制纳指估值。",
    # 黄金核心 + 辅盘
    "iwm_spy_inv": "罗素2000小盘股(IWM)相对标普500(SPY)的60日强弱（逆向避险视角）。<0%代表对经济与利率最敏感的小盘股跑输大盘，实体衰退担忧与避险防御需求升温，利好黄金。",
    "gdx_gld": "反映黄金矿业股ETF(GDX)相对现货黄金(GLD)偏离60日均线的程度。>0%说明权益市场前置定价金价上涨与金矿盈利扩张，是黄金主升浪的高胜率先行指标。",
    "crack_z": "反映RBOB汽油与WTI原油的裂解价差1年滚动Z值（下游消费需求景气度）。Z值<0说明终端出行与通胀需求降温，降息预期与避险情绪升温，利好黄金。",
    "dxy_mom": "美元指数(DXY)的60日涨跌幅（不计入综合分）。【人工判断用法】黄金的核心汇率定价锚：<0%代表美元走弱，为黄金提供强顺风；若黄金主模型看多但美元单边暴涨(>+3%)，需警惕金价高位震荡加剧。",
    "gold_silver_ref": "黄金ETF(GLD)相对白银ETF(SLV)偏离过去1年均值的程度（不计入综合分）。【人工判断用法】>0%说明避险/央行购金主导、黄金独立走强；<0%说明白银工业属性与通胀交易接力，常出现在贵金属牛市中后段。",
    "t10y2y_ref": "美债10Y-2Y期限利差(T10Y2Y，严格施加T-1滞后)的60日变动（不计入综合分）。【人工判断用法】>0代表美债收益率曲线趋陡（常见于降息周期启动或衰退避险定价升温），通常为黄金主升浪提供宏观利率顺风。",
    "move_up_ref": "美林债市波动率指数(MOVE)偏离60日均线（正交不计分参考，与黄金核心因子最大相关仅0.18）。【人工判断用法】>0%代表美债市场动荡加剧、主权债避险需求升温，当黄金主模型看多且MOVE同步飙升时，常对应地缘/财政恐慌引发的黄金加速段。",
    # 原油核心 + 辅盘
    "sox_spx": "反映费城半导体指数(SOX)相对标普500的60日强弱（跨时区严格T-1对齐）。半导体是全球制造业与工业补库周期的核心先行指标，>0%说明全球制造与出口周期向上，同步利好A股制造链与原油工业需求。",
    "xop_oil": "反映美国油气开采股(XOP)相对WTI原油价格的60日强弱。>0%代表上游油气权益资金领先现货油价走强，定价景气回升与供需偏紧。",
    "diesel_crack": "反映取暖油/柴油期货(HO*42)减去WTI原油的柴油裂解价差相对120日均线的偏离度。>0%代表真实全球工业、货运与航运柴油需求强劲，有效过滤纯金融噪音。",
    "rbob_crack": "反映RBOB汽油(RB*42)减去WTI原油的汽油裂解价差1年滚动Z值。>0说明终端居民出行与炼厂成品油利润景气，与柴油裂解构成供需双确认。",
    "dxy": "美元指数(DXY)的60日涨跌幅。<0%代表美元走弱，对以美元计价的国际原油大宗商品形成直接计价红利与全球购买力顺风。",
    "uso_usl": "近月原油ETF(USO)相对12个月期原油ETF(USL)的60日强弱（不计入综合分）。【人工判断用法】衡量原油期货期限结构：>0%对应现货紧缺(Backwardation，多头有正展期收益)；长期<0%说明远期升水(Contango)，现货过剩且展期损耗大，慎追高。",
    "oil_mom60_ref": "WTI清洗后油价的60日中期价格动量（不计入综合分）。【人工判断用法】原油受地缘与OPEC+供给冲击影响大：当主模型供需看多且60日动量>0%时趋势最顺畅；若主模型偏强但油价持续跌破60日均线/动量深负，说明短期供给冲击压制现货，需严控仓位。",
}

ASSET_GUIDANCE: Dict[str, Dict[str, Any]] = {
    "CSI300_ETF": {
        "title": "A股 510300 实盘针对性注意",
        "aux_focus": ["波动收敛 Vol20/Vol60", "大盘风格 ZZ1000/HS300", "股债利差 ERP", "沪市两融"],
        "notes": [
            "主模型已升级为 6 维本土+跨境正交架构（M3_china_macro：离岸人民币 / IF期指基差 / 沪深300量比 / 中美10Y利差 / 中国M1同比+45d / 半导体出口链），19年跨周期有效维度 5.29/6、最大相关仅 0.32，显着降低对单一美元流动性的过度依赖。",
            "A股在 50~55 临界分区对阈值相对敏感：若主分在 45~55 滞回带震荡，建议结合辅盘「波动收敛 <0%」「大盘风格 <0%」与「ERP >5.5%」交叉确认，并优先开启「🛡️ 防接飞刀」与「🧱 死区防阴跌」过滤阴跌磨损。",
            "若触发两段式止损进入二级空仓锁定（0%），须耐心等冷却满 5 日且周末重站 MA20 + 宏观分 ≥50 解锁，切忌在缩量弱反抽中提前抄底。",
        ],
    },
    "NDX": {
        "title": "纳斯达克 NDX 实盘针对性注意",
        "aux_focus": ["新兴/美股 EEM/SPY", "波动率期限 VIX/VIX3M", "科技领涨 NDX/SPX", "高收益信用 HYG/IEF"],
        "notes": [
            "主模型已升级为 7 维全明星正交架构（C3_allstar：标普广度 SPY/RSP / 铜金比 / 10Y实际利率T-1 / 美联储净流动性 / 美国M2二阶加速 / 债市MOVE / 股市VIX偏离），19年有效维度 5.92/7，在 08-14 样本前、15-21 样本内与 22-26 样本外全面领跑。",
            "v5.4 两段式追踪止损与黑天鹅 50% 上限锁已针对单日恐慌闪崩优化（保留 50% 仓位上限而非强清 0%，避免在流动性恐慌底被双面打脸踏空 V 反）。",
            "若主模型因广度/流动性偏弱保持空仓，但 NDX 稳居 MA60 上方且辅盘「NDX/SPX >0% + HYG/IEF >0% + VIX/VIX3M <1.0」，说明科技巨头处于低波独立慢牛，人工可结合风控审慎观察，破 MA60 严守纪律。",
        ],
    },
    "GOLD": {
        "title": "黄金 GC=F 实盘针对性注意",
        "aux_focus": ["金银比 GLD/SLV", "美债曲线 T10Y2Y", "美元指数 DXY", "债市波动 MOVE"],
        "notes": [
            "黄金核心 6 维因子经 19 年双盲复核确认最优，保持原架构不变；作为全球避险资产，已自动豁免美元流动性黑天鹅 50% 仓位上限锁，但仍受顶部超买减半与底部两段式追踪止损双保险保护。",
            "核心因子中的「小盘逆向避险 IWM/SPY」在央行购金或再通胀驱动的牛市中偶有钝化，实盘宜结合辅盘「金银比」「美债曲线 T10Y2Y 趋陡」「DXY 60日动量」与「MOVE 债市避险」综合判断趋势成色。",
            "黄金高波阶段回撤可达 15%~18%，若遇急涨触发超买减半（50%），建议按纪律锁利留底仓，勿追高补满。",
        ],
    },
    "OIL": {
        "title": "原油 WTI 实盘针对性注意",
        "aux_focus": ["原油期限结构 USO/USL", "WTI 60日动量", "实体广度 SPY/RSP", "信用利差 HYG/IEF"],
        "notes": [
            "原油核心 8 维因子经 19 年双盲复核确认最优，保持原架构不变；受地缘冲突与 OPEC+ 突发供给冲击影响极大，单边波动率远高于股指与黄金，实盘严禁满杠杆或单押。",
            "实盘仓位管理建议优先参考仓位图中的虚线「15% 波动率控仓（波控仓位）」，在油价年化波动率飙升至 40%+ 时自动缩仓以控制净值震荡。",
            "若主模型供需因子看多但辅盘「USO/USL <0%（远期升水/现货过剩）」「HYG/IEF <0%」且「WTI 60日动量深负」，说明短期供给冲击或信用收紧占主导，应放慢加仓节奏。",
        ],
    },
    "CN_ROTATION": {
        "title": "A股热门行业轮动（12行业 Top3）实盘注意",
        "aux_focus": ["V5.1 沪深300宏观总阀", "宏观顺风×主线强度(50/50)", "对应高流动性行业ETF"],
        "notes": [
            "信号研究与历史回测均采用 2014–2026 完整连续的官方行业指数（杜绝次新 ETF 样本不足与过拟合），实盘下单时按右侧列表标注的对应主流 ETF（如 159939/515880/512400/515080 等）等权执行。",
            "默认「v5.2 严守总阀 Top3」仅在偶数 ISO 周五收盘调仓，且设缓冲带（现有持仓只要保持在前 5 名就不换出），大幅降低无谓换手；若 V5.1 沪深300 宏观总阀转空（0%），组合果断空仓防系统性大跌。",
            "若希望在熊市/结构市保留抗跌红利/煤炭/电力等独立主线，可在右上角切换「熊市防守50%」对照引擎；高波阶段建议同步参考 15% 波控仓位。",
        ],
    },
    "PORTFOLIO": {
        "title": "4大标的跨资产组合总控（零过拟合资金池 · 闲置十年国债引擎）实盘注意",
        "aux_focus": ["默认动态活跃风险平价(上限50%) / 稳健纯风险平价", "闲置资金承接 511260 十年国债(≥MA60)", "<5% 调仓缓冲带控换手"],
        "notes": [
            "A股 510300、纳指 NDX、黄金 GC=F、原油 WTI 四套独立正交模型跨资产低相关，合并为资金池可在不改任何单标的信号的前提下大幅抬升夏普与资金利用率；右侧列表末尾附有「十年国债ETF 511260」趋势参考行，点击可直接查看国债走势与 MA60。",
            "闲置资金跷跷板引擎（绝不挤占 4 标的进攻仓位）：当 4 标的合计仓位 <100% 时，若周五收盘 511260 ≥ MA60，闲置资金自动切入十年国债 ETF（511260，默认100%或低利率折中50%）；跌破 MA60 自动退回短融/货基（511360，按1.5%年化计）。当前国内 10Y 利率已处历史低位，务必保留 ≥MA60 熔断或选用 50% 折中档控久期风险。",
            "默认开启「🪜 渐进建仓 + 🛡️ 防接飞刀 + 🧷 <5%调仓缓冲带」（仅对已有持仓过滤 <5% 的周频微调，新开仓与止损/清仓永远立即执行），大幅降低无谓换手；回测对所有交易（含国债ETF）均按保守单边 10bps 扣费（实盘国债 ETF 免印花税且佣金约 2bps，净收益通常略高于回测）。",
        ],
    },
    "US_ROTATION": {
        "title": "美股热门行业轮动（10行业 Top3）实盘注意",
        "aux_focus": ["V5.1 纳指宏观总阀", "宏观顺风×主线强度(50/50)", "SPDR/SMH/GDX 行业ETF"],
        "notes": [
            "覆盖美股 10 大热门与全周期板块（半导体 SOX→实盘用 SMH/SOXX、科技 XLK、AI电力公用 XLU、金矿 GDX、能源 XLE、金融 XLF、工业 XLI、医疗 XLV、可选 XLY、必选 XLP），全周期无幸存者偏差。",
            "50% 宏观顺风分（按先验宏观传导链取 3 年滚动分位）+ 50% 波动调整相对强弱（vs 标普500）并扣除短线超买拥挤罚分，既抓 AI/半导体、能源、黄金等大主线，又避免追高接盘。",
            "默认严守 V5.1 纳指宏观总阀 + 单行业两段式波动自适应止损与超买减半；实盘严格按周五收盘信号于下周一执行，周中预览不改仓。",
        ],
    },
}

CN_SECTOR_META: Dict[str, Dict[str, Any]] = {
    "CN_TECH":    {"short": "科技芯片", "name": "科技/芯片 [159939]", "etf": "159939 / 512480", "idx_code": "sh000993", "drivers": ["sox_up", "r10_dn", "small_up", "liq_up"], "driver_txt": "全球半导体·美债实率·成长风格·净流"},
    "CN_TELECOM": {"short": "通信算力", "name": "通信/算力 [515880]", "etf": "515880", "idx_code": "sh000994", "drivers": ["sox_up", "cn10y_dn", "liq_up", "vol_up"], "driver_txt": "算力周期·国债下行·净流·量比"},
    "CN_NONFER":  {"short": "有色金属", "name": "有色金属 [512400]", "etf": "512400", "idx_code": "sh000819", "drivers": ["copper_up", "gold_up", "dxy_dn", "m2_up"], "driver_txt": "铜价·金价·弱美元·美国M2"},
    "CN_COAL":    {"short": "煤炭能源", "name": "煤炭能源 [515220]", "etf": "515220", "idx_code": "sz399998", "drivers": ["oil_up", "cn10y_dn", "large_up", "m2_up"], "driver_txt": "油价·低利率红利·大盘价值·M2"},
    "CN_UTIL":    {"short": "电力公用", "name": "电力/公用 [159611]", "etf": "159611", "idx_code": "sh000995", "drivers": ["cn10y_dn", "large_up", "fdr_dn", "r10_dn"], "driver_txt": "国债下行·大盘防御·FDR宽松·实率"},
    "CN_DIV":     {"short": "中证红利", "name": "中证红利 [515080]", "etf": "515080", "idx_code": "sh000922", "drivers": ["cn10y_dn", "large_up", "fdr_dn", "dxy_dn"], "driver_txt": "国债下行·大盘价值·宽货币·弱美元"},
    "CN_BANK":    {"short": "中证银行", "name": "中证银行 [512800]", "etf": "512800", "idx_code": "sz399986", "drivers": ["large_up", "cn10y_up", "rmb_up", "nfci_dn"], "driver_txt": "大盘权重·利率企稳·汇率·NFCI"},
    "CN_BROKER":  {"short": "证券公司", "name": "证券公司 [512880]", "etf": "512880", "idx_code": "sz399975", "drivers": ["vol_up", "margin_up", "rmb_up", "liq_up"], "driver_txt": "成交量比·两融杠杆·人民币·净流"},
    "CN_DEFENSE": {"short": "中证军工", "name": "中证军工 [512660]", "etf": "512660", "idx_code": "sz399967", "drivers": ["small_up", "fdr_dn", "margin_up", "gold_up"], "driver_txt": "成长风格·宽货币·杠杆情绪·地缘金价"},
    "CN_NEWENG":  {"short": "新能源",   "name": "中证新能 [516160]", "etf": "516160", "idx_code": "sz399808", "drivers": ["small_up", "r10_dn", "copper_up", "rmb_up"], "driver_txt": "成长风格·实率下行·铜周期·人民币"},
    "CN_PHARMA":  {"short": "全指医药", "name": "全指医药 [159938]", "etf": "159938 / 512010", "idx_code": "sh000991", "drivers": ["r10_dn", "cn10y_dn", "rmb_up", "liq_up"], "driver_txt": "中美长久期利率·外资汇率·净流"},
    "CN_CONS":    {"short": "中证消费", "name": "中证消费 [159928]", "etf": "159928", "idx_code": "sh000932", "drivers": ["rmb_up", "large_up", "m2_up", "nfci_dn"], "driver_txt": "外资汇率·核心大盘·M2·金融宽松"},
}

US_SECTOR_META: Dict[str, Dict[str, Any]] = {
    "SOX": {"short": "半导体",   "name": "半导体 SOX [SMH]",  "etf": "SMH / SOXX", "idx_code": "^SOX", "drivers": ["real10_dn", "liq_up", "copper_up", "nfci_dn"], "driver_txt": "实际利率·净流·铜制造周期·NFCI"},
    "XLK": {"short": "科技巨头", "name": "科技巨头 [XLK]",    "etf": "XLK",        "idx_code": "XLK",  "drivers": ["real10_dn", "liq_up", "move_dn", "m2_up"],     "driver_txt": "实际利率·净流·债市MOVE·美国M2"},
    "XLU": {"short": "AI电力",   "name": "公用/电力 [XLU]",   "etf": "XLU",        "idx_code": "XLU",  "drivers": ["dgs10_dn", "risk_off", "m2_up", "move_dn"],    "driver_txt": "美债10Y下行·防御风格·M2·MOVE"},
    "GDX": {"short": "黄金矿业", "name": "黄金矿业 [GDX]",    "etf": "GDX",        "idx_code": "GDX",  "drivers": ["gold_up", "real10_dn", "dxy_dn", "m2_up"],     "driver_txt": "金价·实际利率下行·弱美元·M2"},
    "XLE": {"short": "能源油气", "name": "能源油气 [XLE]",    "etf": "XLE",        "idx_code": "XLE",  "drivers": ["oil_up", "infl_up", "dxy_dn", "diesel_up"],    "driver_txt": "WTI油价·通胀预期·弱美元·柴油裂解"},
    "XLF": {"short": "金融银行", "name": "金融银行 [XLF]",    "etf": "XLF",        "idx_code": "XLF",  "drivers": ["curve_up", "credit_ok", "dgs10_up", "nfci_dn"],"driver_txt": "10Y-2Y曲线·信用利差·利率·NFCI"},
    "XLI": {"short": "工业制造", "name": "工业/军工 [XLI]",   "etf": "XLI",        "idx_code": "XLI",  "drivers": ["copper_up", "diesel_up", "risk_on", "nfci_dn"],"driver_txt": "铜价·柴油货运·风险偏好·NFCI"},
    "XLV": {"short": "医疗医药", "name": "医疗医药 [XLV]",    "etf": "XLV",        "idx_code": "XLV",  "drivers": ["dgs10_dn", "risk_off", "liq_up", "nfci_dn"],   "driver_txt": "美债下行·防御配置·净流·NFCI"},
    "XLY": {"short": "可选消费", "name": "可选消费 [XLY]",    "etf": "XLY",        "idx_code": "XLY",  "drivers": ["risk_on", "credit_ok", "liq_up", "real10_dn"], "driver_txt": "小盘风险偏好·信用健康·净流·实率"},
    "XLP": {"short": "必需消费", "name": "必需消费 [XLP]",    "etf": "XLP",        "idx_code": "XLP",  "drivers": ["dgs10_dn", "risk_off", "real10_dn", "m2_up"],  "driver_txt": "美债下行·避险防御·实率·M2"},
}


def calc_rsi(close: pd.Series, period: int = 14) -> pd.Series:
    delta = close.diff()
    gain = delta.clip(lower=0.0).ewm(alpha=1.0 / period, adjust=False).mean()
    loss = (-delta.clip(upper=0.0)).ewm(alpha=1.0 / period, adjust=False).mean()
    rs = gain / loss.replace(0.0, np.nan)
    return 100.0 - (100.0 / (1.0 + rs))


def _week_end_mask(idx: pd.DatetimeIndex) -> np.ndarray:
    """识别每个 ISO 周在当前交易日历中的最后一个交易日；末行仅在周五(weekday>=4)才确认，杜绝周一至周四实盘信号重绘。"""
    iso = idx.isocalendar()
    wk_key = iso.year.to_numpy(dtype=np.int64) * 100 + iso.week.to_numpy(dtype=np.int64)
    n = len(idx)
    mask = np.zeros(n, dtype=bool)
    if n == 0:
        return mask
    mask[:-1] = wk_key[:-1] != wk_key[1:]
    mask[-1] = idx[-1].weekday() >= 4
    return mask


def apply_3tier_hysteresis(
    score_daily: pd.Series,
    px_daily: pd.Series,
    ma20_daily: pd.Series,
    enter: float = 55.0,
    exit_: float = 45.0,
    left_cap: float = 0.40,
    strict_ma20_entry: bool = False,
) -> pd.Series:
    """v5.0 极简低自由度 3 档滞回状态机（全市场统一规则，仅 3 个核心参数）：
    - 分数 < exit_(45)：清仓 0%；
    - 分数 >= enter(55)：
      - strict_ma20_entry=False（统一3档）：收盘 < MA20 左侧轻仓 40%，收盘 >= MA20 右侧确认 100%（已重仓时不因跌破MA20主动砍仓）；
      - strict_ma20_entry=True（开防接飞刀·统一右侧）：空仓须收盘 >= MA20 才进场 100%，持仓期不以破 MA20 止损；
    - exit_ <= 分数 < enter：滞回死区，维持原仓位不变。
    """
    wk_mask = _week_end_mask(score_daily.index)
    sc_v = score_daily.to_numpy(dtype=float)
    px_v = px_daily.to_numpy(dtype=float)
    ma_v = ma20_daily.to_numpy(dtype=float)
    n = len(sc_v)
    out = np.zeros(n, dtype=float)
    cur = 0.0
    for i in range(n):
        if wk_mask[i]:
            v = sc_v[i]
            if not np.isnan(v):
                above = (not np.isnan(px_v[i])) and (not np.isnan(ma_v[i])) and (px_v[i] >= ma_v[i])
                if v < exit_:
                    cur = 0.0
                elif v >= enter:
                    if cur <= 0.0:
                        if strict_ma20_entry and not above:
                            cur = 0.0
                        else:
                            cur = 1.0 if above else left_cap
                    else:
                        cur = 1.0 if above else max(cur, left_cap)
        out[i] = cur
    return pd.Series(out, index=score_daily.index)


def apply_staged_hysteresis(
    score_daily: pd.Series,
    px_daily: pd.Series,
    ma20_daily: pd.Series,
    enter: float = 55.0,
    exit_: float = 45.0,
    probe_cap: float = 0.35,
    max_step: float = 0.45,
    strict_ma20_entry: bool = False,
) -> pd.Series:
    """v5.3 强约束「首周必试探 · 宏观速度渐进加满」状态机（严格因果无未来函数）：
    - 新开仓强约束：从 0% 新建仓首周必先试探 35%（绝不一上来就 100% 满仓）；
      * strict_ma20_entry=False（关防接飞刀）：分≥55 即可先建 35% 试探仓；
      * strict_ma20_entry=True（开防接飞刀）：须分≥55 且收盘≥MA20 才建 35% 右侧试探仓；
    - 宏观动态加满：持仓期每逢完整周五，若收盘≥MA20 且宏观分 >50，按宏观强度计算本周加仓速度
      step = clip((score - 50) / 15, 0, 1) * 45%（按 5% 取整累加至 100%）：
      * 宏观极强(≥65分)：每周 +45%（约 2 周加满）；
      * 宏观中等(58分)：每周 +25%（约 3 周加满）；
      * 宏观回落至 ≤50 分或收盘 <MA20：自动暂停加仓、延长试探期；
    - 分数 < 45：清仓归零并重置，下次建仓重新从 35% 试探起。
    """
    wk_mask = _week_end_mask(score_daily.index)
    sc_v = score_daily.to_numpy(dtype=float)
    px_v = px_daily.to_numpy(dtype=float)
    ma_v = ma20_daily.to_numpy(dtype=float)
    n = len(sc_v)
    out = np.zeros(n, dtype=float)
    cur = 0.0
    for i in range(n):
        if wk_mask[i]:
            v = sc_v[i]
            if not np.isnan(v):
                above = (not np.isnan(px_v[i])) and (not np.isnan(ma_v[i])) and (px_v[i] >= ma_v[i])
                if v < exit_:
                    cur = 0.0
                elif cur <= 0.0:
                    if v >= enter and ((not strict_ma20_entry) or above):
                        cur = probe_cap
                else:
                    if above and v > 50.0 and cur < 1.0:
                        speed = min(1.0, max(0.0, (v - 50.0) / 15.0))
                        step = speed * max_step
                        cur = min(1.0, round((cur + step) * 20.0) / 20.0)
        out[i] = cur
    return pd.Series(out, index=score_daily.index)


def apply_simple_hysteresis(
    score_daily: pd.Series,
    enter: float = 60.0,
    exit_: float = 40.0,
    px_daily: pd.Series | None = None,
    ma20_daily: pd.Series | None = None,
    strict_ma20_entry: bool = False,
) -> pd.Series:
    """每周最后交易日检查 0/1 滞回状态机（用于对比引擎 Rank756 / Soft / Binary）。"""
    wk_mask = _week_end_mask(score_daily.index)
    vals = score_daily.to_numpy(dtype=float)
    px_vals = px_daily.to_numpy(dtype=float) if px_daily is not None else None
    ma_vals = ma20_daily.to_numpy(dtype=float) if ma20_daily is not None else None
    n = len(vals)
    pos = np.zeros(n, dtype=float)
    cur = 0.0
    for i in range(n):
        if wk_mask[i]:
            v = vals[i]
            if not np.isnan(v):
                if v < exit_:
                    cur = 0.0
                elif v >= enter and cur <= 0.0:
                    above_ma20 = (
                        px_vals is not None
                        and ma_vals is not None
                        and (not np.isnan(px_vals[i]))
                        and (not np.isnan(ma_vals[i]))
                        and (px_vals[i] >= ma_vals[i])
                    )
                    if (not strict_ma20_entry) or above_ma20:
                        cur = 1.0
        pos[i] = cur
    return pd.Series(pos, index=score_daily.index)


def apply_deadzone_ma60_guard(
    base_pos: pd.Series,
    score_daily: pd.Series,
    px: pd.Series,
    ma20: pd.Series,
    ma60: pd.Series,
    deadzone_hi: float = 55.0,
    release_score: float = 60.0,
    cap_pos: float = 0.50,
) -> pd.Series:
    """v5.4 可选风控开关「死区防阴跌」：持仓期若周五收盘跌破 MA60 且宏观分回落至 <55 滞回死区，先主动减半至 50% 防结构性阴跌；
    待周五收盘重新站上 MA20 或宏观分回升至 >=60 时解除压仓（严格周频因果，无未来函数）。"""
    wk_mask = _week_end_mask(px.index)
    bp_v = base_pos.to_numpy(dtype=float).copy()
    sc_v = score_daily.reindex(px.index).to_numpy(dtype=float)
    px_v = px.to_numpy(dtype=float)
    m20_v = ma20.to_numpy(dtype=float)
    m60_v = ma60.to_numpy(dtype=float)
    capped = False
    for i in range(len(bp_v)):
        if bp_v[i] <= 0.0:
            capped = False
            continue
        if wk_mask[i]:
            ab20 = (not np.isnan(px_v[i])) and (not np.isnan(m20_v[i])) and (px_v[i] >= m20_v[i])
            ab60 = (not np.isnan(px_v[i])) and (not np.isnan(m60_v[i])) and (px_v[i] >= m60_v[i])
            sc_ok = not np.isnan(sc_v[i])
            if (not ab60) and sc_ok and (sc_v[i] < deadzone_hi):
                capped = True
            elif ab20 or (sc_ok and sc_v[i] >= release_score):
                capped = False
        if capped and bp_v[i] > cap_pos:
            bp_v[i] = cap_pos
    return pd.Series(bp_v, index=px.index, dtype=float)


def apply_vol_trailing_stop(
    base_pos: pd.Series,
    px: pd.Series,
    ma20: pd.Series,
    score_daily: pd.Series | None = None,
    vol_mult: float = 0.75,
    floor_pct: float = 0.12,
    cap_pct: float = 0.25,
    confirm_days: int = 3,
    cooldown_days: int = 5,
    deep_mult: float = 1.35,
    deep_cap: float = 0.32,
    soft_cap: float = 0.50,
    reentry_score: float = 50.0,
    vol60_arr: np.ndarray | None = None,
    wk_mask_arr: np.ndarray | None = None,
    staged_reentry: bool = False,
    probe_cap: float = 0.35,
    max_step: float = 0.45,
) -> Tuple[pd.Series, pd.Series, pd.Series]:
    """v5.1 顶底对称 · 两段式波动自适应追踪止损与安全空仓解锁（严格因果无未来函数）：
    - 一级预警减半（软止损, state=1）：持仓期收盘首次击穿 stop_px = wave_peak×(1 - clip(0.75×Vol60, 12%, 25%))，
      先将仓位降至 50%（与顶部超买减半对称），防止单日恐慌闪崩次日 V 型暴涨被锁死踏空；
    - 二级确认清仓（硬止损, state=2）：连续 3 个交易日收盘 <= stop_px（确认有效破位），或单日深破极端止损线
      wave_peak×(1 - min(32%, 1.35×thr))，当日彻底清仓至 0% 进入空仓止损锁定；
    - 空仓安全解锁（防二次接飞刀）：
      * 二级空仓锁定(state=2)须同时满足：冷却 ≥5 个交易日 + 周末收盘 ≥MA20 + 宏观综合分 ≥50，才解除锁定恢复仓位并重置 wave_peak；
      * 一级减半预警(state=1)在周末收盘 ≥MA20 且宏观分 ≥50 时解除预警恢复仓位并重置 wave_peak；
      * 底层周频信号本身归零(bp<=0)时，自动重置进入正常信号空仓周期。
    返回: (pos_after_stop, stop_price_series, stop_state_series[0正常/1一级减半/2二级空仓锁定])
    """
    v60_v = vol60_arr if vol60_arr is not None else (px.pct_change().rolling(60, min_periods=20).std() * np.sqrt(252)).to_numpy(dtype=float)
    wk_mask = wk_mask_arr if wk_mask_arr is not None else _week_end_mask(px.index)
    bp_v = base_pos.to_numpy(dtype=float)
    px_v = px.to_numpy(dtype=float)
    m20_v = ma20.to_numpy(dtype=float)
    sc_v = score_daily.reindex(px.index).to_numpy(dtype=float) if score_daily is not None else None
    n = len(px_v)

    # 向量化预计算每步布尔条件与阈值，避免在 Python 循环中数百万次调用 np.isnan
    px_valid = ~np.isnan(px_v)
    ab20_list = (px_valid & (~np.isnan(m20_v)) & (px_v >= m20_v)).tolist()
    if sc_v is None:
        sc_ok_list = [True] * n
    else:
        sc_ok_list = (np.isnan(sc_v) | (sc_v >= reentry_score)).tolist()
    thr_arr = np.where(np.isnan(v60_v), floor_pct, np.minimum(cap_pct, np.maximum(floor_pct, vol_mult * v60_v)))
    deep_arr = np.minimum(deep_cap, thr_arr * deep_mult)

    bp_list = bp_v.tolist()
    px_list = px_v.tolist()
    px_ok_list = px_valid.tolist()
    wk_list = wk_mask.tolist()
    thr_list = thr_arr.tolist()
    deep_list = deep_arr.tolist()
    sc_list = sc_v.tolist() if sc_v is not None else None

    out = [0.0] * n
    stop_px_arr = [np.nan] * n
    state_arr = [0] * n

    wave_peak = -1.0  # sentinel when unset (all market prices > 0)
    has_peak = False
    state = 0  # 0=normal, 1=stage1_soft_cut(50%), 2=stage2_hard_stop(0%)
    days_in_stop = 0
    below_streak = 0
    reentry_cap = 1.0

    for i in range(n):
        bp = bp_list[i]
        if bp <= 0.0:
            state = 0
            has_peak = False
            days_in_stop = 0
            below_streak = 0
            reentry_cap = 1.0
            continue

        thr = thr_list[i]
        if state == 2:
            days_in_stop += 1
            if wk_list[i] and ab20_list[i] and (days_in_stop >= cooldown_days) and sc_ok_list[i]:
                state = 0
                days_in_stop = 0
                below_streak = 0
                reentry_cap = probe_cap if staged_reentry else 1.0
                p = px_list[i]
                if px_ok_list[i]:
                    wave_peak = p
                    has_peak = True
                    stop_px_arr[i] = wave_peak * (1.0 - thr)
                else:
                    has_peak = False
                out[i] = reentry_cap if (staged_reentry and bp > reentry_cap) else bp
                state_arr[i] = 0
            else:
                state_arr[i] = 2
            continue

        if staged_reentry and reentry_cap < 1.0 and state == 0 and wk_list[i] and ab20_list[i]:
            sc_i = sc_list[i] if sc_list is not None else 65.0
            if sc_i == sc_i and sc_i > 50.0:
                speed = max(0.0, min(1.0, (sc_i - 50.0) / 15.0))
                step = round((speed * max_step) / 0.05) * 0.05
                if step > 0.0:
                    reentry_cap = min(1.0, round((reentry_cap + step) / 0.05) * 0.05)

        eff_bp = reentry_cap if (staged_reentry and bp > reentry_cap) else bp

        if not px_ok_list[i]:
            out[i] = soft_cap if (state == 1 and eff_bp > soft_cap) else eff_bp
            state_arr[i] = state
            continue

        p = px_list[i]
        if (not has_peak) or (p > wave_peak):
            wave_peak = p
            has_peak = True
        s_line = wave_peak * (1.0 - thr)
        d_line = wave_peak * (1.0 - deep_list[i])
        stop_px_arr[i] = s_line

        if p <= s_line:
            below_streak += 1
        else:
            below_streak = 0

        if state == 0:
            if p <= d_line:
                state = 2
                days_in_stop = 0
                below_streak = 0
                has_peak = False
                reentry_cap = 1.0
                state_arr[i] = 2
            elif p <= s_line:
                state = 1
                out[i] = soft_cap if eff_bp > soft_cap else eff_bp
                state_arr[i] = 1
            else:
                out[i] = eff_bp
                state_arr[i] = 0
        else:  # state == 1 (Stage-1 soft cut 50%)
            if p <= d_line or below_streak >= confirm_days:
                state = 2
                days_in_stop = 0
                below_streak = 0
                has_peak = False
                reentry_cap = 1.0
                state_arr[i] = 2
            elif wk_list[i] and ab20_list[i] and sc_ok_list[i]:
                state = 0
                below_streak = 0
                wave_peak = p
                has_peak = True
                out[i] = eff_bp
                state_arr[i] = 0
                stop_px_arr[i] = wave_peak * (1.0 - thr)
            else:
                out[i] = soft_cap if eff_bp > soft_cap else eff_bp
                state_arr[i] = 1

    return (
        pd.Series(out, index=px.index, dtype=float),
        pd.Series(stop_px_arr, index=px.index, dtype=float),
        pd.Series(state_arr, index=px.index, dtype=np.int8),
    )


def apply_euphoria_trim(
    base_pos: pd.Series,
    px: pd.Series,
    rsi_hi: float = 80.0,
    bias_hi: float = 0.12,
    trim_to: float = 0.5,
    rsi_arr: np.ndarray | None = None,
    bias20_arr: np.ndarray | None = None,
) -> Tuple[pd.Series, pd.Series]:
    """日频防情绪尖顶超买阀（trim_to=0.5 锁利留底仓，防止强牛卖飞）。"""
    bp_vals = base_pos.to_numpy(dtype=float)
    rv_vals = rsi_arr if rsi_arr is not None else calc_rsi(px, 14).to_numpy(dtype=float)
    bv_vals = bias20_arr if bias20_arr is not None else (px / px.rolling(20).mean() - 1.0).to_numpy(dtype=float)
    valid = (~np.isnan(rv_vals)) & (~np.isnan(bv_vals))
    trip_on = (valid & ((rv_vals >= rsi_hi) | (bv_vals >= bias_hi))).tolist()
    trip_off = (valid & (rv_vals <= 65.0) & (bv_vals <= 0.04)).tolist()
    bp_list = bp_vals.tolist()

    n = len(bp_list)
    out = [0.0] * n
    tripped = [False] * n
    trimmed = False
    for i in range(n):
        if not trimmed:
            if trip_on[i]:
                trimmed = True
        elif trip_off[i]:
            trimmed = False
        tripped[i] = trimmed
        bp = bp_list[i]
        out[i] = trim_to if (trimmed and bp > trim_to) else bp
    return pd.Series(out, index=px.index, dtype=float), pd.Series(tripped, index=px.index, dtype=bool)


def _clean_list(s: pd.Series, decimals: int = 4) -> List[float | int | None]:
    arr = s.to_numpy(dtype=float)
    fin = np.isfinite(arr)
    if decimals == 0:
        if fin.all():
            return np.rint(arr).astype(np.int64).tolist()
        vals = np.where(fin, np.rint(arr), 0.0).astype(np.int64).tolist()
        return [v if ok else None for v, ok in zip(vals, fin.tolist())]
    if fin.all():
        return np.round(arr, decimals).tolist()
    vals = np.where(fin, np.round(arr, decimals), 0.0).tolist()
    return [v if ok else None for v, ok in zip(vals, fin.tolist())]


def _clean_int_list(s: pd.Series) -> List[int]:
    return [int(v) for v in s.to_numpy()]


def _backtest_stats(
    px: pd.Series,
    raw_pos: pd.Series,
    lag: int,
    start: str,
    end: str,
    clip_oil: bool = False,
    cost_bps: float = 10.0,
    cash_apr: float = 0.0,
) -> Dict[str, float]:
    r = px.pct_change().fillna(0.0)
    if clip_oil:
        r = r.clip(-0.30, 0.30)
    eff = raw_pos.shift(lag).fillna(0.0)
    rs, ws = r.loc[start:end], eff.loc[start:end]
    if len(rs) < 20:
        return dict(trades=0, win_rate=0.0, pl=0.0, cagr=0.0, bh_cagr=0.0, sharpe=0.0, mdd=0.0, bh_mdd=0.0)
    daily_cash = cash_apr / 252.0
    sr = ws * rs + (1.0 - ws).clip(lower=0.0) * daily_cash - ws.diff().abs().fillna(0.0) * (cost_bps / 10000.0)
    ws_arr = ws.to_numpy(dtype=float)
    sr_arr = sr.to_numpy(dtype=float)
    trs: List[float] = []
    eq = 1.0
    act = False
    for w, r_i in zip(ws_arr, sr_arr):
        if w > 0.0:
            act = True
            eq *= 1.0 + r_i
        elif act:
            eq *= 1.0 + r_i
            trs.append(eq - 1.0)
            eq = 1.0
            act = False
    if act:
        trs.append(eq - 1.0)
    arr = np.array(trs, dtype=float)
    wr = float((arr > 0).mean() * 100.0) if len(arr) else 0.0
    aw = float(arr[arr > 0].mean() * 100.0) if (arr > 0).any() else 0.0
    al = float(abs(arr[arr <= 0].mean()) * 100.0) if (arr <= 0).any() else 0.0
    pl = aw / al if al > 0 else 0.0
    eqc = np.cumprod(1.0 + sr_arr)
    bhc = np.cumprod(1.0 + rs.to_numpy(dtype=float))
    yrs = max(len(rs) / 252.0, 1e-6)
    sr_std = float(np.std(sr_arr, ddof=1)) if len(sr_arr) > 1 else 0.0
    sr_mean = float(np.mean(sr_arr))
    eq_peak = np.maximum.accumulate(eqc)
    bh_peak = np.maximum.accumulate(bhc)
    return dict(
        trades=int(len(arr)),
        win_rate=round(wr, 1),
        pl=round(pl, 2),
        cagr=round(float((eqc[-1] ** (1.0 / yrs) - 1.0) * 100.0), 2),
        bh_cagr=round(float((bhc[-1] ** (1.0 / yrs) - 1.0) * 100.0), 2),
        sharpe=round(float((sr_mean * 252.0) / (sr_std * np.sqrt(252.0))) if sr_std > 0 else 0.0, 2),
        mdd=round(float(np.min(eqc / eq_peak - 1.0) * 100.0), 2),
        bh_mdd=round(float(np.min(bhc / bh_peak - 1.0) * 100.0), 2),
    )


def _compute_single_continuous(
    raw_s: pd.Series,
    thresh_num: float | None,
    pass_dir: str,
    idx: pd.DatetimeIndex,
    scale: float = 1.0,
) -> Tuple[pd.Series, pd.Series, pd.Series]:
    s = (raw_s * scale).reindex(idx)
    sign = 1.0 if pass_dir == "gt" else -1.0
    thr = 0.0 if thresh_num is None else float(thresh_num)
    rstd = s.rolling(252, min_periods=60).std().replace(0, np.nan)
    z = (sign * (s - thr) / rstd).clip(-6.0, 6.0)
    soft = 100.0 / (1.0 + np.exp(-1.5 * z))
    soft[s.isna() | rstd.isna()] = np.nan
    ds = sign * s
    rank504 = ds.rolling(504, min_periods=120).rank(pct=True) * 100.0
    rank756 = ds.rolling(756, min_periods=120).rank(pct=True) * 100.0
    return soft, rank504, rank756


def _compute_z_series(
    raw_s: pd.Series,
    thresh_num: float | None,
    pass_dir: str,
    idx: pd.DatetimeIndex,
    scale: float = 1.0,
) -> pd.Series:
    s = (raw_s * scale).reindex(idx)
    sign = 1.0 if pass_dir == "gt" else -1.0
    thr = 0.0 if thresh_num is None else float(thresh_num)
    rstd = s.rolling(252, min_periods=60).std().replace(0, np.nan)
    z = (sign * (s - thr) / rstd).clip(-6.0, 6.0)
    z[s.isna() | rstd.isna()] = np.nan
    return z


def _compute_obs_continuous(
    raw_s: pd.Series,
    thresh_num: float | None,
    pass_dir: str,
    idx: pd.DatetimeIndex,
    scale: float = 1.0,
    aux_spec: Tuple[pd.Series, float | None, str, float] | None = None,
) -> Tuple[pd.Series, pd.Series, pd.Series]:
    """计算严格无未来函数的连续打分；OR 复合条件先取主/副标准化方向分最大值 z_comb=max(z1,z2)，再统一计算滚动分位，避免分位均值虚高。"""
    if aux_spec is None:
        return _compute_single_continuous(raw_s, thresh_num, pass_dir, idx, scale)
    z1 = _compute_z_series(raw_s, thresh_num, pass_dir, idx, scale)
    aux_s, aux_thr, aux_dir, aux_sc = aux_spec
    z2 = _compute_z_series(aux_s, aux_thr, aux_dir, idx, aux_sc)
    z_comb = pd.concat([z1, z2], axis=1).max(axis=1)
    soft = 100.0 / (1.0 + np.exp(-1.5 * z_comb))
    soft[z_comb.isna()] = np.nan
    r504 = z_comb.rolling(504, min_periods=120).rank(pct=True) * 100.0
    r756 = z_comb.rolling(756, min_periods=120).rank(pct=True) * 100.0
    return soft, r504, r756


def _build_engine_bundle(
    px: pd.Series,
    score_bin: pd.Series,
    score_soft: pd.Series,
    score_rank: pd.Series,
    score_rank756: pd.Series,
    dates_idx: pd.DatetimeIndex,
    is_end: str,
    oos_start: str,
    last_dt: str,
    clip_oil: bool = False,
    vol20: pd.Series | None = None,
    blackswan_d: pd.Series | None = None,
    ma20_in: pd.Series | None = None,
    ma60_in: pd.Series | None = None,
    is_start: str = "2015-01-01",
    pre_end: str = "2014-12-31",
) -> Dict[str, Any]:
    if vol20 is None:
        vol20 = px.pct_change().rolling(20).std() * np.sqrt(252)
    start_dt = dates_idx[0].strftime("%Y-%m-%d")
    ma20 = ma20_in.reindex(dates_idx) if ma20_in is not None else px.rolling(20, min_periods=10).mean()
    ma60 = ma60_in.reindex(dates_idx) if ma60_in is not None else px.rolling(60, min_periods=20).mean()
    wk_mask_vt = _week_end_mask(dates_idx)
    vt_scale_arr = (0.15 / vol20.replace(0, np.nan)).clip(0.25, 1.0).fillna(0.5).to_numpy(dtype=float)

    def _bt_windows(pos_s: pd.Series) -> Dict[str, Dict[str, float]]:
        out_bt: Dict[str, Dict[str, float]] = {}
        if start_dt < "2014-01-01":
            out_bt["PRE"] = _backtest_stats(px, pos_s, 1, start_dt, pre_end, clip_oil)
        out_bt["IS"] = _backtest_stats(px, pos_s, 1, max(start_dt, is_start), is_end, clip_oil)
        out_bt["OOS"] = _backtest_stats(px, pos_s, 1, oos_start, last_dt, clip_oil)
        out_bt["ALL"] = _backtest_stats(px, pos_s, 1, start_dt, last_dt, clip_oil)
        return out_bt

    def _apply_weekly_vol_target(pos_s: pd.Series) -> pd.Series:
        """周频 15% 波动率控仓（仅周五或主仓位变仓日按 Vol20 重算权重，消除日内微碎换手，严格无未来函数）。"""
        pv = pos_s.to_numpy(dtype=float)
        out_v = np.zeros(len(pv), dtype=float)
        cur = 0.0
        for i in range(len(pv)):
            if pv[i] <= 0.0:
                cur = 0.0
            elif wk_mask_vt[i] or i == 0 or pv[i] != pv[i - 1]:
                cur = pv[i] * vt_scale_arr[i]
            out_v[i] = cur
        return pd.Series(out_v, index=pos_s.index)

    def _finalize_pos(base_s: pd.Series, sc_s: pd.Series, staged: bool = False, deadzone_guard: bool = False) -> Tuple[pd.Series, pd.Series, pd.Series, pd.Series]:
        b = base_s.copy()
        if deadzone_guard:
            b = apply_deadzone_ma60_guard(b, sc_s, px, ma20, ma60)
        if blackswan_d is not None:
            # 黑天鹅双红灯齐亮时，风险资产施加 50% 仓位上限锁（黄金豁免）
            b = b.where(~blackswan_d, b.clip(upper=0.5))
        b, stop_px, stop_st = apply_vol_trailing_stop(b, px, ma20, score_daily=sc_s, staged_reentry=staged)
        p, _ = apply_euphoria_trim(b, px, 80.0, 0.12, 0.5)
        p_vt = _apply_weekly_vol_target(p)
        return p, p_vt, stop_px, stop_st

    dec_px = 3 if float(px.dropna().iloc[-1]) < 20.0 else 2

    def _pack_engine(
        label: str,
        enter_th: float,
        exit_th: float,
        sc: pd.Series,
        p: pd.Series,
        p_vt: pd.Series,
        s_px: pd.Series,
        s_st: pd.Series,
        pm: pd.Series,
        pm_vt: pd.Series,
        sm_px: pd.Series,
        sm_st: pd.Series,
    ) -> Dict[str, Any]:
        return {
            "label": label,
            "enter": enter_th,
            "exit": exit_th,
            "score": _clean_list(sc, 1),
            "pos": _clean_list(p * 100.0, 0),
            "pos_vt": _clean_list(p_vt * 100.0, 0),
            "stop_px": _clean_list(s_px, dec_px),
            "stop_state": _clean_int_list(s_st),
            "backtest": _bt_windows(p),
            "backtest_vt": _bt_windows(p_vt),
            "pos_ma20": _clean_list(pm * 100.0, 0),
            "pos_vt_ma20": _clean_list(pm_vt * 100.0, 0),
            "stop_px_ma20": _clean_list(sm_px, dec_px),
            "stop_state_ma20": _clean_int_list(sm_st),
            "backtest_ma20": _bt_windows(pm),
            "backtest_vt_ma20": _bt_windows(pm_vt),
        }

    out: Dict[str, Any] = {}

    # 1. v5.3 默认全市场统一引擎（smart 键名保持前后端兼容）：
    #    - 关渐进建仓：原 v5.1 统一 3 档 (0/40/100%) / +MA20 右侧 (0/100%)
    #    - 开渐进建仓（v5.3推荐默认）：首周必先 35% 试探，后续按宏观分动态速度渐进加满至 100%（与防接飞刀正交互补）
    p3, p3_vt, s3, st3 = _finalize_pos(apply_3tier_hysteresis(score_rank756, px, ma20, 55.0, 45.0, 0.40, strict_ma20_entry=False), score_rank756)
    p3m, p3m_vt, s3m, st3m = _finalize_pos(apply_3tier_hysteresis(score_rank756, px, ma20, 55.0, 45.0, 0.40, strict_ma20_entry=True), score_rank756)
    smart_eng = _pack_engine("v5.3 统一3档 (0/40/100%)", 55.0, 45.0, score_rank756, p3, p3_vt, s3, st3, p3m, p3m_vt, s3m, st3m)

    pst, pst_vt, sst, stst = _finalize_pos(apply_staged_hysteresis(score_rank756, px, ma20, 55.0, 45.0, 0.35, 0.45, strict_ma20_entry=False), score_rank756, staged=True)
    pstm, pstm_vt, sstm, ststm = _finalize_pos(apply_staged_hysteresis(score_rank756, px, ma20, 55.0, 45.0, 0.35, 0.45, strict_ma20_entry=True), score_rank756, staged=True)
    smart_eng.update({
        "pos_st": _clean_list(pst * 100.0, 0),
        "pos_vt_st": _clean_list(pst_vt * 100.0, 0),
        "stop_px_st": _clean_list(sst, dec_px),
        "stop_state_st": _clean_int_list(stst),
        "backtest_st": _bt_windows(pst),
        "backtest_vt_st": _bt_windows(pst_vt),
        "pos_ma20_st": _clean_list(pstm * 100.0, 0),
        "pos_vt_ma20_st": _clean_list(pstm_vt * 100.0, 0),
        "stop_px_ma20_st": _clean_list(sstm, dec_px),
        "stop_state_ma20_st": _clean_int_list(ststm),
        "backtest_ma20_st": _bt_windows(pstm),
        "backtest_vt_ma20_st": _bt_windows(pstm_vt),
    })
    # v5.4 可选「死区防阴跌」开关 4 组合 (_dz / _ma20_dz / _st_dz / _ma20_st_dz)
    for dz_suf, raw_b, is_st in [
        ("_dz", apply_3tier_hysteresis(score_rank756, px, ma20, 55.0, 45.0, 0.40, strict_ma20_entry=False), False),
        ("_ma20_dz", apply_3tier_hysteresis(score_rank756, px, ma20, 55.0, 45.0, 0.40, strict_ma20_entry=True), False),
        ("_st_dz", apply_staged_hysteresis(score_rank756, px, ma20, 55.0, 45.0, 0.35, 0.45, strict_ma20_entry=False), True),
        ("_ma20_st_dz", apply_staged_hysteresis(score_rank756, px, ma20, 55.0, 45.0, 0.35, 0.45, strict_ma20_entry=True), True),
    ]:
        pdz, pdz_vt, sdz, stdz = _finalize_pos(raw_b, score_rank756, staged=is_st, deadzone_guard=True)
        smart_eng.update({
            f"pos{dz_suf}": _clean_list(pdz * 100.0, 0),
            f"pos_vt{dz_suf}": _clean_list(pdz_vt * 100.0, 0),
            f"stop_px{dz_suf}": _clean_list(sdz, dec_px),
            f"stop_state{dz_suf}": _clean_int_list(stdz),
            f"backtest{dz_suf}": _bt_windows(pdz),
            f"backtest_vt{dz_suf}": _bt_windows(pdz_vt),
        })
    out["smart"] = smart_eng

    # 2. 对照引擎（Rank756 0/100%、Rank504、Soft、Binary、2/3多数票、3/3共振）
    specs = [
        ("rank756", "3年分位 (0/100%)", score_rank756, 55.0, 45.0),
        ("rank504", "2年分位 (0/100%)", score_rank, 55.0, 45.0),
        ("soft", "软 Sigmoid (连续)", score_soft, 60.0, 40.0),
        ("binary", "硬门槛 0-1 (清单)", score_bin, 60.0, 40.0),
    ]
    raw_pos_map: Dict[str, Tuple[pd.Series, pd.Series]] = {}
    for ekey, elabel, sc, enter_th, exit_th in specs:
        raw_p = apply_simple_hysteresis(sc, enter_th, exit_th, px, ma20, strict_ma20_entry=False)
        raw_pm = apply_simple_hysteresis(sc, enter_th, exit_th, px, ma20, strict_ma20_entry=True)
        raw_pos_map[ekey] = (raw_p, raw_pm)
        p, p_vt, sp, sst = _finalize_pos(raw_p, sc)
        pm, pm_vt, spm, sstm = _finalize_pos(raw_pm, sc)
        out[ekey] = _pack_engine(elabel, enter_th, exit_th, sc, p, p_vt, sp, sst, pm, pm_vt, spm, sstm)

    pr, prm = raw_pos_map["rank756"]
    ps, psm = raw_pos_map["soft"]
    pb, pbm = raw_pos_map["binary"]

    all_valid = score_rank756.notna() & score_soft.notna() & score_bin.notna()
    sc_cons = pd.concat([score_rank756, score_soft, score_bin], axis=1).mean(axis=1).where(all_valid, np.nan)

    p_cons, p_cons_vt, s_cons, st_cons = _finalize_pos(pd.concat([pr, ps, pb], axis=1).min(axis=1), sc_cons)
    p_cons_m, p_cons_m_vt, s_cons_m, st_cons_m = _finalize_pos(pd.concat([prm, psm, pbm], axis=1).min(axis=1), sc_cons)
    out["consensus"] = _pack_engine("3引擎全票共振 (3/3)", 55.0, 45.0, sc_cons, p_cons, p_cons_vt, s_cons, st_cons, p_cons_m, p_cons_m_vt, s_cons_m, st_cons_m)

    v_cnt = (pr > 0).astype(int) + (ps > 0).astype(int) + (pb > 0).astype(int)
    p_v23, p_v23_vt, s_v23, st_v23 = _finalize_pos(pd.concat([pr, ps, pb], axis=1).max(axis=1).where(v_cnt >= 2, 0.0), sc_cons)
    v_cnt_m = (prm > 0).astype(int) + (psm > 0).astype(int) + (pbm > 0).astype(int)
    p_v23_m, p_v23_m_vt, s_v23_m, st_v23_m = _finalize_pos(pd.concat([prm, psm, pbm], axis=1).max(axis=1).where(v_cnt_m >= 2, 0.0), sc_cons)
    out["vote23"] = _pack_engine("2/3 多数票共振", 55.0, 45.0, sc_cons, p_v23, p_v23_vt, s_v23, st_v23, p_v23_m, p_v23_m_vt, s_v23_m, st_v23_m)

    return out


def _pack_observable(
    oid: str,
    name: str,
    source: str,
    raw_series: pd.Series,
    cond_series: pd.Series,
    unit: str,
    threshold_text: str,
    threshold_num: float | None,
    pass_dir: str,
    idx: pd.DatetimeIndex,
    scale: float = 1.0,
    decimals: int = 2,
    aux_spec: Tuple[pd.Series, float | None, str, float] | None = None,
    aux_only: bool = False,
    warmup_idx: pd.DatetimeIndex | None = None,
) -> Dict[str, Any]:
    s = (raw_series * scale).reindex(idx)
    c = cond_series.reindex(idx)
    ok_arr: List[int | None] = []
    for sv, cv in zip(s.to_numpy(), c.to_numpy()):
        if pd.isna(sv) or pd.isna(cv):
            ok_arr.append(None)
        else:
            ok_arr.append(1 if bool(cv) else 0)
    latest = s.dropna().iloc[-1] if s.notna().any() else np.nan
    chg20 = (s.iloc[-1] - s.iloc[-21]) if len(s) > 21 and pd.notna(s.iloc[-1]) and pd.notna(s.iloc[-21]) else np.nan
    ok_now = bool(c.iloc[-1]) if pd.notna(c.iloc[-1]) and pd.notna(s.iloc[-1]) else False
    calc_idx = warmup_idx if warmup_idx is not None else idx
    soft_s, rank504_s, rank756_s = _compute_obs_continuous(raw_series, threshold_num, pass_dir, calc_idx, scale, aux_spec=aux_spec)
    if warmup_idx is not None:
        soft_s = soft_s.reindex(idx)
        rank504_s = rank504_s.reindex(idx)
        rank756_s = rank756_s.reindex(idx)
    return {
        "id": oid,
        "name": name,
        "source": source,
        "unit": unit,
        "desc": OBS_DESCS.get(oid, ""),
        "threshold_text": threshold_text,
        "threshold_num": threshold_num,
        "pass_dir": pass_dir,
        "aux_only": bool(aux_only),
        "latest": None if pd.isna(latest) else round(float(latest), decimals),
        "chg20": None if pd.isna(chg20) else round(float(chg20), decimals),
        "ok": ok_now,
        "ok_series": ok_arr,
        "soft_series": _clean_list(soft_s, 0),
        "rank_series": _clean_list(rank504_s, 0),
        "rank756_series": _clean_list(rank756_s, 0),
        "series": _clean_list(s, decimals),
    }


def _align_asof_lag1(series: pd.Series, target_idx: pd.DatetimeIndex) -> pd.Series:
    """严格无未来函数跨时区对齐：对于每个中国交易日 T，仅取海外自然日 <= T-1 的最新已收盘数据。"""
    s = series.dropna().sort_index()
    if s.empty:
        return pd.Series(np.nan, index=target_idx)
    lagged_days = target_idx - pd.Timedelta(days=1)
    aligned = s.reindex(lagged_days, method="ffill")
    aligned.index = target_idx
    return aligned


def _rank756_simple(raw_s: pd.Series, pass_dir: str, idx: pd.DatetimeIndex) -> pd.Series:
    _, _, r756 = _compute_obs_continuous(raw_s, 0.0, pass_dir, idx, scale=1.0)
    return r756


def _precompute_rotation_features(
    px_df: pd.DataFrame,
    bench_px: pd.Series,
    macro_fit_df: pd.DataFrame,
) -> Dict[str, Any]:
    """一次性预计算同一市场所有轮动子引擎共用的滚动特征，消除 12 倍重复计算。"""
    idx = px_df.index
    cols = list(px_df.columns)
    rets_df = px_df.pct_change().fillna(0.0)
    bench_r = bench_px.pct_change().fillna(0.0)
    rel_px = px_df.div(bench_px, axis=0)
    rs60 = rel_px / rel_px.shift(60) - 1.0
    rs20 = rel_px / rel_px.shift(20) - 1.0
    vol60_df = px_df.pct_change().rolling(60, min_periods=20).std() * np.sqrt(252)
    rs_raw = (0.7 * rs60 + 0.3 * rs20) / vol60_df.clip(lower=0.12)
    rs_pct = rs_raw.rank(axis=1, pct=True) * 100.0
    ma20_df = px_df.rolling(20, min_periods=10).mean()
    ma20_strict_df = px_df.rolling(20).mean()
    ma60_df = px_df.rolling(60, min_periods=20).mean()
    bias20_df = px_df / ma20_df - 1.0
    bias20_euph_df = px_df / ma20_strict_df - 1.0
    rsi_df = pd.DataFrame({c: calc_rsi(px_df[c], 14) for c in cols}, index=idx)
    ov_pen = (
        ((rsi_df - 75.0).clip(lower=0.0) / 15.0) * 10.0
        + ((bias20_df - 0.10).clip(lower=0.0) / 0.10) * 10.0
    ).clip(upper=15.0).fillna(0.0)
    mf = macro_fit_df.reindex(idx)[cols]
    wk_mask = _week_end_mask(idx)
    iso_wk = idx.isocalendar().week.to_numpy(dtype=np.int64)
    return {
        "rets_df": rets_df,
        "bench_r": bench_r,
        "rs60": rs60,
        "rs_pct": rs_pct,
        "ma20_df": ma20_df,
        "ma60_df": ma60_df,
        "ov_pen": ov_pen,
        "mf": mf,
        "wk_mask": wk_mask,
        "iso_wk": iso_wk,
        "px_arr": px_df.to_numpy(dtype=float),
        "ma20_arr": ma20_df.to_numpy(dtype=float),
        "ma60_arr": ma60_df.to_numpy(dtype=float),
        "mf_arr": mf.to_numpy(dtype=float),
        "vol60_map": {c: vol60_df[c].to_numpy(dtype=float) for c in cols},
        "rsi_map": {c: rsi_df[c].to_numpy(dtype=float) for c in cols},
        "bias20_euph_map": {c: bias20_euph_df[c].to_numpy(dtype=float) for c in cols},
    }


def _run_sector_rotation(
    px_df: pd.DataFrame,
    bench_px: pd.Series,
    macro_fit_df: pd.DataFrame,
    broad_pos: pd.Series,
    blackswan: pd.Series | None,
    top_k: int = 3,
    rank_buf: int = 2,
    w_macro: float = 0.50,
    w_rs: float = 0.50,
    defensive_cap: float = 0.00,
    rebal_weeks: int = 2,
    strict_ma20: bool = False,
    use_sector_stop: bool = True,
    use_macro_valve: bool = True,
    precomp: Dict[str, Any] | None = None,
) -> Tuple[pd.DataFrame, pd.DataFrame, pd.DataFrame, pd.DataFrame]:
    """
    v5.2 统一低自由度「宏观总阀 + 热门行业轮动 Top N」核心引擎（严格因果无未来函数）：
      - 仅在完整确认的周频收盘日（偶数 ISO 周周五或每周周五）触发换仓；
      - 行业综合分 = w_macro * 宏观顺风分(3年滚动分位) + w_rs * 波动调整相对强弱分位 - 短线拥挤超买罚分；
      - 换仓缓冲带：已有持仓只要排名维持在 top_k + rank_buf 内就不换出，抑制换手磨损；
      - 宏观总阀（沿用 v5.1）：总阀开启时按 broad_pos (40%/100%) 等权配给 Top N；总阀关闭时默认严守空仓(0%)，
        或防守模式允许宏观顺风≥55且站上 MA20 & MA60 的独立强势行业最多占 defensive_cap(50%)；
      - 单行业均叠加 v5.1 两段式波动自适应追踪止损与 RSI80/乖离12% 超买减半。
    """
    idx = px_df.index
    cols = list(px_df.columns)
    n_days = len(idx)
    n_sec = len(cols)
    pc = precomp if precomp is not None else _precompute_rotation_features(px_df, bench_px, macro_fit_df)
    rs60 = pc["rs60"]
    rs_pct = pc["rs_pct"]
    ma20_df = pc["ma20_df"]
    ov_pen = pc["ov_pen"]
    mf = pc["mf"]
    comp_df = (w_macro * mf + w_rs * rs_pct - ov_pen).clip(0.0, 100.0)

    wk_mask = pc["wk_mask"]
    iso_wk = pc["iso_wk"]
    comp_arr = comp_df.to_numpy(dtype=float)
    mf_arr = pc["mf_arr"]
    px_arr = pc["px_arr"]
    ma20_arr = pc["ma20_arr"]
    ma60_arr = pc["ma60_arr"]
    bp_arr = broad_pos.reindex(idx).fillna(0.0).to_numpy(dtype=float) if use_macro_valve else np.ones(n_days, dtype=float)
    bs_arr = (
        blackswan.reindex(idx).fillna(False).to_numpy(dtype=bool)
        if (blackswan is not None and use_macro_valve)
        else np.zeros(n_days, dtype=bool)
    )

    weights = np.zeros((n_days, n_sec), dtype=float)
    held: List[int] = []
    cur_w = np.zeros(n_sec, dtype=float)
    prev_bp = 0.0

    for i in range(n_days):
        bp = bp_arr[i]
        is_bs = bs_arr[i]

        # 实时同步宏观总阀硬空仓/减半（如 V5.1 宽基触发二级止损 0% 或一级减半 50%，当日立即同步，杜绝空仓期仍留红底）
        if use_macro_valve and defensive_cap <= 0.0 and bp <= 0.0:
            held = []
            cur_w = np.zeros(n_sec, dtype=float)
            weights[i] = cur_w
            prev_bp = bp
            continue

        if wk_mask[i]:
            just_opened = use_macro_valve and (prev_bp <= 0.0) and (bp > 0.0)
            do_rebal = (rebal_weeks == 1) or (iso_wk[i] % rebal_weeks == 0) or just_opened
            if do_rebal:
                scores = comp_arr[i]
                valid = (~np.isnan(scores)) & (~np.isnan(px_arr[i]))
                if int(valid.sum()) >= top_k:
                    order = np.argsort(np.where(valid, -scores, 1e9))
                    ranks = np.empty(n_sec, dtype=int)
                    ranks[order] = np.arange(1, n_sec + 1)

                    def _eligible(j: int) -> bool:
                        if not valid[j]:
                            return False
                        ab20 = (not np.isnan(ma20_arr[i, j])) and (px_arr[i, j] >= ma20_arr[i, j])
                        ab60 = (not np.isnan(ma60_arr[i, j])) and (px_arr[i, j] >= ma60_arr[i, j])
                        if bp > 0.0:
                            return True
                        if defensive_cap <= 0.0:
                            return False
                        mf_ok = (not np.isnan(mf_arr[i, j])) and (mf_arr[i, j] >= 55.0)
                        return mf_ok and ab20 and ab60

                    new_held: List[int] = []
                    for j in held:
                        if _eligible(j) and ranks[j] <= top_k + rank_buf:
                            new_held.append(j)
                    for j in order:
                        if len(new_held) >= top_k:
                            break
                        if int(j) not in new_held and _eligible(int(j)):
                            if bp > 0.0 and strict_ma20:
                                ab20 = (not np.isnan(ma20_arr[i, int(j)])) and (px_arr[i, int(j)] >= ma20_arr[i, int(j)])
                                if not ab20:
                                    continue
                            new_held.append(int(j))

                    held = new_held
                    cur_w = np.zeros(n_sec, dtype=float)
                    if held:
                        total_cap = bp if bp > 0.0 else defensive_cap
                        if is_bs:
                            total_cap = min(total_cap, 0.50)
                        slot_w = total_cap / float(top_k)
                        for j in held:
                            cur_w[j] = slot_w

        # v5.4 修复：非调仓周五若宏观总阀阶梯加仓（如奇数周 35%->80%->100%），同步等比放大现有持仓至总阀上限；
        # 若盘中/日频宽基总阀缩仓（如一级软止损降至 50%），当日立即等比压降组合总仓位不超过总阀上限
        if use_macro_valve and cur_w.sum() > 0.0:
            cap_now = bp if bp > 0.0 else defensive_cap
            if is_bs:
                cap_now = min(cap_now, 0.50)
            if cur_w.sum() > cap_now + 1e-6:
                cur_w = cur_w * (cap_now / cur_w.sum())
            elif wk_mask[i] and bp > 0.0 and held and cur_w.sum() < cap_now - 1e-6:
                target_sum = cap_now * (len(held) / float(top_k))
                if target_sum > cur_w.sum() + 1e-6:
                    cur_w = cur_w * (target_sum / cur_w.sum())

        weights[i] = cur_w
        prev_bp = bp

    w_df = pd.DataFrame(weights, index=idx, columns=cols)
    if use_sector_stop:
        v60_m = pc["vol60_map"]
        rsi_m = pc["rsi_map"]
        b20_m = pc["bias20_euph_map"]
        for c in cols:
            w_c = w_df[c]
            if (w_c > 0.0).any():
                norm_p = (w_c > 0.0).astype(float)
                p_stop, _, _ = apply_vol_trailing_stop(
                    norm_p, px_df[c], ma20_df[c], score_daily=comp_df[c],
                    vol60_arr=v60_m[c], wk_mask_arr=wk_mask,
                )
                p_trim, _ = apply_euphoria_trim(
                    p_stop, px_df[c], 80.0, 0.12, 0.5,
                    rsi_arr=rsi_m[c], bias20_arr=b20_m[c],
                )
                w_df[c] = w_c * p_trim

    return w_df, comp_df, rs60, rs_pct


def _rotation_vt_weights(
    w_df: pd.DataFrame,
    px_df: pd.DataFrame,
    rets_df: pd.DataFrame | None = None,
    wk_mask: np.ndarray | None = None,
) -> pd.DataFrame:
    """周频 15% 波动率控仓（仅周五重算缩放系数，严格因果无未来函数）。"""
    wm = wk_mask if wk_mask is not None else _week_end_mask(w_df.index)
    r_df = rets_df if rets_df is not None else px_df.pct_change().fillna(0.0)
    port_r = (w_df.shift(1).fillna(0.0) * r_df).sum(axis=1)
    pvol20 = port_r.rolling(20, min_periods=10).std() * np.sqrt(252)
    vt_scale = (0.15 / pvol20.replace(0, np.nan)).clip(0.35, 1.0).fillna(1.0)
    vt_s = vt_scale.where(wm).ffill().fillna(1.0)
    return w_df.mul(vt_s, axis=0)


def _rotation_backtest_and_nav(
    px_df: pd.DataFrame,
    w_df: pd.DataFrame,
    bench_px: pd.Series,
    is_end: str,
    oos_start: str,
    last_dt: str,
    cost_bps: float = 10.0,
    rets_df: pd.DataFrame | None = None,
    bench_r_s: pd.Series | None = None,
) -> Tuple[pd.Series, Dict[str, Dict[str, float]]]:
    """严格 T+1 执行与单边 10bps 换手扣费，返回策略日净值曲线与 IS/OOS/ALL 回测统计。"""
    rets = rets_df if rets_df is not None else px_df.pct_change().fillna(0.0)
    eff_w = w_df.shift(1).fillna(0.0)
    turnover = eff_w.diff().abs().fillna(0.0).sum(axis=1)
    port_r = (eff_w * rets).sum(axis=1) - turnover * (cost_bps / 10000.0)
    bench_r = bench_r_s if bench_r_s is not None else bench_px.pct_change().fillna(0.0)
    nav_s = pd.Series(np.cumprod(1.0 + port_r.to_numpy(dtype=float)), index=px_df.index)

    def _stats(start: str, end: str) -> Dict[str, float]:
        sr = port_r.loc[start:end]
        br = bench_r.loc[start:end]
        tw = eff_w.loc[start:end].sum(axis=1)
        to = turnover.loc[start:end]
        if len(sr) < 20:
            return dict(trades=0, win_rate=0.0, pl=0.0, cagr=0.0, bh_cagr=0.0, sharpe=0.0, mdd=0.0, bh_mdd=0.0, ann_turn=0.0)
        ws_arr = tw.to_numpy(dtype=float)
        sr_arr = sr.to_numpy(dtype=float)
        br_arr = br.to_numpy(dtype=float)
        trs: List[float] = []
        eq = 1.0
        act = False
        for w_i, r_i in zip(ws_arr, sr_arr):
            if w_i > 0.0:
                act = True
                eq *= 1.0 + r_i
            elif act:
                eq *= 1.0 + r_i
                trs.append(eq - 1.0)
                eq = 1.0
                act = False
        if act:
            trs.append(eq - 1.0)
        arr = np.array(trs, dtype=float)
        wr = float((arr > 0).mean() * 100.0) if len(arr) else 0.0
        aw = float(arr[arr > 0].mean() * 100.0) if (arr > 0).any() else 0.0
        al = float(abs(arr[arr <= 0].mean()) * 100.0) if (arr <= 0).any() else 0.0
        pl = aw / al if al > 0 else 0.0
        eqc = np.cumprod(1.0 + sr_arr)
        bhc = np.cumprod(1.0 + br_arr)
        yrs = max(len(sr_arr) / 252.0, 1e-6)
        sr_std = float(np.std(sr_arr, ddof=1)) if len(sr_arr) > 1 else 0.0
        sr_mean = float(np.mean(sr_arr))
        return dict(
            trades=int(len(arr)),
            win_rate=round(wr, 1),
            pl=round(pl, 2),
            cagr=round(float((eqc[-1] ** (1.0 / yrs) - 1.0) * 100.0), 2),
            bh_cagr=round(float((bhc[-1] ** (1.0 / yrs) - 1.0) * 100.0), 2),
            sharpe=round(float((sr_mean * 252.0) / (sr_std * np.sqrt(252.0))) if sr_std > 0 else 0.0, 2),
            mdd=round(float(np.min(eqc / np.maximum.accumulate(eqc) - 1.0) * 100.0), 2),
            bh_mdd=round(float(np.min(bhc / np.maximum.accumulate(bhc) - 1.0) * 100.0), 2),
            ann_turn=round(float(to.mean() * 252.0), 1),
        )

    start_dt = px_df.index[0].strftime("%Y-%m-%d")
    return nav_s, {"IS": _stats(start_dt, is_end), "OOS": _stats(oos_start, last_dt), "ALL": _stats(start_dt, last_dt)}


def _encode_holdings_daily(w_df: pd.DataFrame, col_to_idx: Dict[str, int]) -> List[str]:
    """将每日持仓权重编码为极简索引串（如 '2:33,5:33,7:33'，空仓为 ''），前端按 sector_names 解码，大幅缩减离线包体积。"""
    cols = list(w_df.columns)
    c_ids = [col_to_idx[c] for c in cols]
    arr = w_df.to_numpy(dtype=float)
    out: List[str] = []
    for row in arr:
        parts = []
        for idx_c in np.argsort(-row):
            v = row[idx_c]
            if v > 0.005:
                parts.append(f"{c_ids[idx_c]}:{int(round(v * 100))}")
        out.append(",".join(parts))
    return out


def _decode_holdings_str(code_str: str, sector_shorts: List[str]) -> str:
    if not code_str:
        return "空仓观望(0%)"
    parts = []
    for item in code_str.split(","):
        if ":" in item:
            ci, wt = item.split(":", 1)
            parts.append(f"{sector_shorts[int(ci)]}{wt}%")
    return " · ".join(parts) if parts else "空仓观望(0%)"


def _build_rotation_asset(
    asset_key: str,
    code: str,
    name: str,
    short_name: str,
    bench_name: str,
    source_label: str,
    px_df: pd.DataFrame,
    bench_px: pd.Series,
    macro_fit_df: pd.DataFrame,
    broad_score: pd.Series,
    broad_pos: pd.Series,
    blackswan: pd.Series,
    sector_meta: Dict[str, Dict[str, Any]],
    broad_pos_ma20: pd.Series | None = None,
    broad_pos_st: pd.Series | None = None,
    broad_pos_ma20_st: pd.Series | None = None,
) -> Dict[str, Any]:
    idx = px_df.index
    last_dt = idx[-1].date().isoformat()
    bench_nav = bench_px / float(bench_px.dropna().iloc[0])

    # Build 6 switchable rotation engines (compatible with V5.1 engine keys)
    engine_defs = [
        ("smart",     "v5.2 严守总阀 Top3", dict(top_k=3, rank_buf=2, w_macro=0.50, w_rs=0.50, defensive_cap=0.00, rebal_weeks=2, use_sector_stop=True, use_macro_valve=True)),
        ("vote23",    "熊市防守50% Top3",   dict(top_k=3, rank_buf=2, w_macro=0.50, w_rs=0.50, defensive_cap=0.50, rebal_weeks=2, use_sector_stop=True, use_macro_valve=True)),
        ("consensus", "纯宏观顺风 Top3",    dict(top_k=3, rank_buf=2, w_macro=1.00, w_rs=0.00, defensive_cap=0.00, rebal_weeks=2, use_sector_stop=True, use_macro_valve=True)),
        ("rank756",   "周频快轮动 Top3",    dict(top_k=3, rank_buf=2, w_macro=0.50, w_rs=0.50, defensive_cap=0.00, rebal_weeks=1, use_sector_stop=True, use_macro_valve=True)),
        ("soft",      "双主线集中 Top2",    dict(top_k=2, rank_buf=2, w_macro=0.50, w_rs=0.50, defensive_cap=0.00, rebal_weeks=2, use_sector_stop=True, use_macro_valve=True)),
        ("binary",    "纯动量无总阀对照",   dict(top_k=3, rank_buf=2, w_macro=0.00, w_rs=1.00, defensive_cap=1.00, rebal_weeks=2, use_sector_stop=False, use_macro_valve=False)),
    ]

    engines: Dict[str, Any] = {}
    smart_w = None
    smart_comp = None
    smart_rs60 = None
    smart_rs_pct = None
    smart_nav = None
    sec_cols = list(px_df.columns)
    col_to_idx = {c: i for i, c in enumerate(sec_cols)}
    sector_shorts = [sector_meta[c]["short"] for c in sec_cols]
    sector_etfs = [sector_meta[c]["etf"] for c in sec_cols]

    precomp = _precompute_rotation_features(px_df, bench_px, macro_fit_df)
    rets_pc = precomp["rets_df"]
    bench_r_pc = precomp["bench_r"]
    wk_mask_pc = precomp["wk_mask"]

    for ekey, elabel, kw in engine_defs:
        w0, comp0, rs60_0, rspct_0 = _run_sector_rotation(px_df, bench_px, macro_fit_df, broad_pos, blackswan, strict_ma20=False, precomp=precomp, **kw)
        wm, _, _, _ = _run_sector_rotation(px_df, bench_px, macro_fit_df, broad_pos_ma20 if broad_pos_ma20 is not None else broad_pos, blackswan, strict_ma20=True, precomp=precomp, **kw)
        w0_vt = _rotation_vt_weights(w0, px_df, rets_df=rets_pc, wk_mask=wk_mask_pc)
        wm_vt = _rotation_vt_weights(wm, px_df, rets_df=rets_pc, wk_mask=wk_mask_pc)

        nav0, bt0 = _rotation_backtest_and_nav(px_df, w0, bench_px, "2021-12-31", "2022-01-01", last_dt, rets_df=rets_pc, bench_r_s=bench_r_pc)
        nav0_vt, bt0_vt = _rotation_backtest_and_nav(px_df, w0_vt, bench_px, "2021-12-31", "2022-01-01", last_dt, rets_df=rets_pc, bench_r_s=bench_r_pc)
        navm, btm = _rotation_backtest_and_nav(px_df, wm, bench_px, "2021-12-31", "2022-01-01", last_dt, rets_df=rets_pc, bench_r_s=bench_r_pc)
        navm_vt, btm_vt = _rotation_backtest_and_nav(px_df, wm_vt, bench_px, "2021-12-31", "2022-01-01", last_dt, rets_df=rets_pc, bench_r_s=bench_r_pc)

        # Portfolio score curve: broad macro score (or vectorized top-k mean comp score for pure RS)
        if kw["use_macro_valve"]:
            sc_curve = broad_score
        else:
            c_arr = comp0.to_numpy(dtype=float)
            k_top = min(kw["top_k"], c_arr.shape[1])
            c_safe = np.where(np.isnan(c_arr), -1e9, c_arr)
            part = np.partition(c_safe, -k_top, axis=1)[:, -k_top:]
            valid_cnt = (part > -1e8).sum(axis=1)
            top_sum = np.where(part > -1e8, part, 0.0).sum(axis=1)
            sc_curve = pd.Series(np.where(valid_cnt > 0, top_sum / np.maximum(valid_cnt, 1), np.nan), index=idx)

        engines[ekey] = {
            "label": elabel,
            "enter": 55.0,
            "exit": 45.0,
            "score": _clean_list(sc_curve, 1),
            "pos": _clean_list(w0.sum(axis=1) * 100.0, 0),
            "pos_vt": _clean_list(w0_vt.sum(axis=1) * 100.0, 0),
            "nav": _clean_list(nav0, 3),
            "nav_vt": _clean_list(nav0_vt, 3),
            "holdings": _encode_holdings_daily(w0, col_to_idx),
            "backtest": bt0,
            "backtest_vt": bt0_vt,
            "pos_ma20": _clean_list(wm.sum(axis=1) * 100.0, 0),
            "pos_vt_ma20": _clean_list(wm_vt.sum(axis=1) * 100.0, 0),
            "nav_ma20": _clean_list(navm, 3),
            "nav_vt_ma20": _clean_list(navm_vt, 3),
            "holdings_ma20": _encode_holdings_daily(wm, col_to_idx),
            "backtest_ma20": btm,
            "backtest_vt_ma20": btm_vt,
        }
        if ekey == "smart":
            smart_w = w0
            smart_comp = comp0
            smart_rs60 = rs60_0
            smart_rs_pct = rspct_0
            smart_nav = nav0
            if broad_pos_st is not None:
                wst, _, _, _ = _run_sector_rotation(px_df, bench_px, macro_fit_df, broad_pos_st, blackswan, strict_ma20=False, precomp=precomp, **kw)
                wstm, _, _, _ = _run_sector_rotation(px_df, bench_px, macro_fit_df, broad_pos_ma20_st if broad_pos_ma20_st is not None else broad_pos_st, blackswan, strict_ma20=True, precomp=precomp, **kw)
                wst_vt = _rotation_vt_weights(wst, px_df, rets_df=rets_pc, wk_mask=wk_mask_pc)
                wstm_vt = _rotation_vt_weights(wstm, px_df, rets_df=rets_pc, wk_mask=wk_mask_pc)
                nav_st, bt_st = _rotation_backtest_and_nav(px_df, wst, bench_px, "2021-12-31", "2022-01-01", last_dt, rets_df=rets_pc, bench_r_s=bench_r_pc)
                nav_vt_st, bt_vt_st = _rotation_backtest_and_nav(px_df, wst_vt, bench_px, "2021-12-31", "2022-01-01", last_dt, rets_df=rets_pc, bench_r_s=bench_r_pc)
                nav_mst, bt_mst = _rotation_backtest_and_nav(px_df, wstm, bench_px, "2021-12-31", "2022-01-01", last_dt, rets_df=rets_pc, bench_r_s=bench_r_pc)
                nav_vt_mst, bt_vt_mst = _rotation_backtest_and_nav(px_df, wstm_vt, bench_px, "2021-12-31", "2022-01-01", last_dt, rets_df=rets_pc, bench_r_s=bench_r_pc)
                engines[ekey].update({
                    "pos_st": _clean_list(wst.sum(axis=1) * 100.0, 0),
                    "pos_vt_st": _clean_list(wst_vt.sum(axis=1) * 100.0, 0),
                    "nav_st": _clean_list(nav_st, 3),
                    "nav_vt_st": _clean_list(nav_vt_st, 3),
                    "holdings_st": _encode_holdings_daily(wst, col_to_idx),
                    "backtest_st": bt_st,
                    "backtest_vt_st": bt_vt_st,
                    "pos_ma20_st": _clean_list(wstm.sum(axis=1) * 100.0, 0),
                    "pos_vt_ma20_st": _clean_list(wstm_vt.sum(axis=1) * 100.0, 0),
                    "nav_ma20_st": _clean_list(nav_mst, 3),
                    "nav_vt_ma20_st": _clean_list(nav_vt_mst, 3),
                    "holdings_ma20_st": _encode_holdings_daily(wstm, col_to_idx),
                    "backtest_ma20_st": bt_mst,
                    "backtest_vt_ma20_st": bt_vt_mst,
                })

    assert smart_w is not None and smart_comp is not None and smart_rs60 is not None and smart_rs_pct is not None and smart_nav is not None

    # Pack each candidate hot sector as an observable row (sorted by latest composite score descending)
    cols_sorted = list(smart_comp.iloc[-1].sort_values(ascending=False).index)
    obs_list: List[Dict[str, Any]] = []
    for c in cols_sorted:
        m = sector_meta[c]
        rs60_pct_s = (smart_rs60[c] * 100.0).reindex(idx)
        comp_s = smart_comp[c].reindex(idx)
        mf_s = macro_fit_df[c].reindex(idx)
        rsp_s = smart_rs_pct[c].reindex(idx)
        w_s = (smart_w[c] * 100.0).reindex(idx)
        px_c = px_df[c].reindex(idx)
        first_valid = px_c.dropna().iloc[0] if px_c.notna().any() else 1.0
        px_norm = (px_c / float(first_valid)) * 100.0
        latest_rs = rs60_pct_s.dropna().iloc[-1] if rs60_pct_s.notna().any() else np.nan
        chg20 = (rs60_pct_s.iloc[-1] - rs60_pct_s.iloc[-21]) if len(rs60_pct_s) > 21 and pd.notna(rs60_pct_s.iloc[-1]) and pd.notna(rs60_pct_s.iloc[-21]) else np.nan
        latest_mf = mf_s.dropna().iloc[-1] if mf_s.notna().any() else np.nan
        latest_rsp = rsp_s.dropna().iloc[-1] if rsp_s.notna().any() else np.nan
        latest_comp = comp_s.dropna().iloc[-1] if comp_s.notna().any() else np.nan
        latest_w = float(w_s.iloc[-1]) if pd.notna(w_s.iloc[-1]) else 0.0
        obs_list.append({
            "id": c,
            "name": m["name"],
            "short": m["short"],
            "etf": m["etf"],
            "idx_code": m["idx_code"],
            "source": source_label,
            "unit": "%",
            "desc": f"【实盘映射 ETF】{m['etf']}（回测指数 {m['idx_code']}）。先验宏观传导锚：{m['driver_txt']}。综合打分 = 50% 宏观顺风分(3年分位) + 50% 波动调整相对强弱(vs {bench_name}) - 短线超买拥挤罚分。",
            "threshold_text": f"宏{int(round(latest_mf)) if pd.notna(latest_mf) else '-'}·强{int(round(latest_rsp)) if pd.notna(latest_rsp) else '-'}",
            "driver_txt": m["driver_txt"],
            "threshold_num": 0.0,
            "pass_dir": "gt",
            "aux_only": False,
            "latest": None if pd.isna(latest_rs) else round(float(latest_rs), 1),
            "chg20": None if pd.isna(chg20) else round(float(chg20), 1),
            "ok": bool(latest_w > 0.5),
            "ok_series": [1 if (pd.notna(v) and v > 0.5) else 0 for v in w_s.to_numpy()],
            "soft_series": _clean_list(mf_s, 0),
            "rank_series": _clean_list(rsp_s, 0),
            "rank756_series": _clean_list(comp_s, 0),
            "weight_series": _clean_list(w_s, 0),
            "px_series": _clean_list(px_norm, 1),
            "series": _clean_list(rs60_pct_s, 1),
            "latest_comp": None if pd.isna(latest_comp) else round(float(latest_comp), 1),
            "latest_macro": None if pd.isna(latest_mf) else int(round(float(latest_mf))),
            "latest_rs_rank": None if pd.isna(latest_rsp) else int(round(float(latest_rsp))),
            "latest_weight": int(round(latest_w)),
        })

    nav_vol20 = smart_nav.pct_change().rolling(20, min_periods=10).std() * np.sqrt(252)
    nav_rsi = calc_rsi(smart_nav, 14)
    nav_bias = (smart_nav / smart_nav.rolling(20, min_periods=10).mean() - 1.0) * 100.0
    smart_pos_s = smart_w.sum(axis=1)
    smart_vt_pos_s = pd.Series(engines["smart"]["pos_vt"], index=idx, dtype=float) / 100.0
    latest_h = _decode_holdings_str(engines["smart"]["holdings"][-1], sector_shorts)

    return {
        "code": code,
        "name": name,
        "short_name": short_name,
        "is_rotation": True,
        "dims": len(obs_list),
        "dates": [d.strftime("%Y-%m-%d") for d in idx],
        "price": _clean_list(smart_nav, 3),
        "ma20": _clean_list(smart_nav.rolling(20, min_periods=10).mean(), 3),
        "ma60": _clean_list(smart_nav.rolling(60, min_periods=20).mean(), 3),
        "score": engines["smart"]["score"],
        "pos": engines["smart"]["pos"],
        "pos_vt": engines["smart"]["pos_vt"],
        "rsi14": _clean_list(nav_rsi, 1),
        "bias20": _clean_list(nav_bias, 2),
        "guidance": ASSET_GUIDANCE.get(asset_key, {}),
        "rotation": {
            "bench_name": bench_name,
            "bench_nav": _clean_list(bench_nav, 3),
            "sector_keys": sec_cols,
            "sector_shorts": sector_shorts,
            "sector_etfs": sector_etfs,
            "broad_valve_pos": _clean_list(broad_pos.reindex(idx).fillna(0.0) * 100.0, 0),
            "broad_valve_pos_ma20": _clean_list((broad_pos_ma20 if broad_pos_ma20 is not None else broad_pos).reindex(idx).fillna(0.0) * 100.0, 0),
            "broad_valve_pos_st": _clean_list((broad_pos_st if broad_pos_st is not None else broad_pos).reindex(idx).fillna(0.0) * 100.0, 0),
            "broad_valve_pos_ma20_st": _clean_list((broad_pos_ma20_st if broad_pos_ma20_st is not None else broad_pos).reindex(idx).fillna(0.0) * 100.0, 0),
            "broad_valve_score": _clean_list(broad_score.reindex(idx), 1),
            "top_k": 3,
            "rank_buf": 2,
            "rebal_rule": "偶数 ISO 周五收盘调仓 · Top3等权 · 跌出前5名换出",
        },
        "latest": {
            "date": last_dt,
            "price": round(float(smart_nav.iloc[-1]), 3),
            "chg1d": round(float(smart_nav.pct_change().iloc[-1] * 100.0), 2),
            "score": round(float(engines["smart"]["score"][-1] or 0.0), 1),
            "pos": int(round(float(smart_pos_s.iloc[-1] * 100.0))),
            "pos_vt": int(round(float(smart_vt_pos_s.iloc[-1] * 100.0))),
            "stop_state": 0,
            "stop_px": None,
            "rsi14": round(float(nav_rsi.iloc[-1]), 1) if pd.notna(nav_rsi.iloc[-1]) else 50.0,
            "bias20": round(float(nav_bias.iloc[-1]), 2) if pd.notna(nav_bias.iloc[-1]) else 0.0,
            "vol20": round(float(nav_vol20.iloc[-1] * 100.0), 1) if pd.notna(nav_vol20.iloc[-1]) else 0.0,
            "euphoria_tripped": False,
            "is_midweek": bool(idx[-1].weekday() < 4),
            "fuse_note": f"当前持仓: {latest_h} | 宏观总阀: {int(round(float(broad_pos.iloc[-1]*100)))}%",
        },
        "observables": obs_list,
        "engines": engines,
        "backtest": engines["smart"]["backtest"],
    }


def _apply_rebal_buffer_4(W_risk: pd.DataFrame, buf: float = 0.05) -> pd.DataFrame:
    """对 4 大风险资产施加无交易缓冲带（严格因果）：
    - 建仓（0% -> >0%）与清仓/止损（>0% -> 0%）永远立即执行；
    - 持续持仓期若单标权重周频变动幅度 < buf(5%) 则维持原仓位不动，大幅削减无谓换手与镜像债市调仓；
    - 若总仓位因保留旧权重而超过 100%，按比例等比归一至 100%。
    """
    if buf <= 0.0:
        return W_risk
    arr = W_risk.to_numpy(dtype=float)
    n, m = arr.shape
    out = np.zeros_like(arr)
    prev = np.zeros(m, dtype=float)
    for i in range(n):
        cur = arr[i]
        nxt = np.zeros(m, dtype=float)
        for j in range(m):
            if cur[j] <= 1e-9 or prev[j] <= 1e-9:
                nxt[j] = cur[j]
            elif abs(cur[j] - prev[j]) < buf:
                nxt[j] = prev[j]
            else:
                nxt[j] = cur[j]
        s_tot = float(nxt.sum())
        if s_tot > 1.0 + 1e-9:
            nxt = nxt / s_tot
        out[i] = nxt
        prev = nxt
    return pd.DataFrame(out, index=W_risk.index, columns=W_risk.columns)


def _build_cn10y_bond_series(dom_raw: pd.DataFrame | None, idx: pd.DatetimeIndex, wk_s: pd.Series) -> Dict[str, Any]:
    """构建严格无未来函数的 19 年十年国债 ETF 全收益与 MA60 趋势序列：
    - 2017-08-24 起：100% 使用实盘可交易的国泰十年国债 ETF (511260) 前复权收盘价；
    - 2017-08-24 之前：使用中债登 CN10Y 收益率按修正久期 7.5 合成全收益（扣除 0.20%/年管理托管费），
      按上市首日比值无缝锚定，并对 2017-08-24 前的 MA60 信号额外施加 T-1 滞后（因中债收益率盘后公布）。
    """
    cn10y_raw = dom_raw["CN10Y"].dropna().sort_index() if (dom_raw is not None and "CN10Y" in dom_raw.columns) else pd.Series(dtype=float)
    etf_raw = dom_raw["ETF511260_CLOSE"].dropna().sort_index() if (dom_raw is not None and "ETF511260_CLOSE" in dom_raw.columns) else pd.Series(dtype=float)

    if cn10y_raw.empty and etf_raw.empty:
        zeros = pd.Series(0.0, index=idx)
        return {
            "bond_r": zeros,
            "bond_px": pd.Series(100.0, index=idx),
            "bond_ma60": pd.Series(100.0, index=idx),
            "bond_bull_wk": pd.Series(False, index=idx),
            "cn10y": pd.Series(np.nan, index=idx),
            "splice_date": None,
        }

    syn_px = pd.Series(dtype=float)
    if not cn10y_raw.empty:
        y_dec = cn10y_raw / 100.0
        dy = y_dec.diff().fillna(0.0)
        syn_r = ((y_dec.shift(1).fillna(y_dec.iloc[0]) - 0.0020) / 252.0 - 7.5 * dy).clip(-0.05, 0.05)
        syn_px = pd.Series(np.cumprod(1.0 + syn_r.to_numpy(dtype=float)) * 100.0, index=cn10y_raw.index)

    if not etf_raw.empty and not syn_px.empty:
        splice_dt = etf_raw.index[0]
        syn_pre_anchor = syn_px.loc[:splice_dt]
        anchor_syn = float(syn_pre_anchor.iloc[-1]) if not syn_pre_anchor.empty else float(syn_px.iloc[0])
        scale_f = float(etf_raw.iloc[0]) / max(anchor_syn, 1e-9)
        bond_px_cn = pd.concat([syn_px.loc[syn_px.index < splice_dt] * scale_f, etf_raw]).sort_index()
        bond_px_cn = bond_px_cn[~bond_px_cn.index.duplicated(keep="last")]
    elif not etf_raw.empty:
        splice_dt = etf_raw.index[0]
        bond_px_cn = etf_raw.copy()
    else:
        splice_dt = pd.Timestamp("2099-12-31")
        bond_px_cn = syn_px.copy()

    bond_r_cn = bond_px_cn.pct_change().fillna(0.0)
    bond_ma60_cn = bond_px_cn.rolling(60, min_periods=20).mean()
    above60_raw = bond_px_cn >= bond_ma60_cn
    bond_bull_cn = above60_raw.copy()
    pre_mask = bond_bull_cn.index < splice_dt
    if pre_mask.any():
        bond_bull_cn.loc[pre_mask] = above60_raw.shift(1).loc[pre_mask].fillna(False)

    bond_r = bond_r_cn.reindex(idx).fillna(0.0)
    bond_px = bond_px_cn.reindex(idx, method="ffill")
    bond_ma60 = bond_ma60_cn.reindex(idx, method="ffill")
    bond_bull_wk = bond_bull_cn.reindex(idx, method="ffill").fillna(False).where(wk_s).ffill().fillna(False)
    cn10y_aligned = cn10y_raw.reindex(idx, method="ffill") if not cn10y_raw.empty else pd.Series(np.nan, index=idx)

    return {
        "bond_r": bond_r,
        "bond_px": bond_px,
        "bond_ma60": bond_ma60,
        "bond_bull_wk": bond_bull_wk,
        "cn10y": cn10y_aligned,
        "splice_date": splice_dt.date().isoformat() if splice_dt.year < 2099 else None,
    }


def _build_portfolio_asset(assets: Dict[str, Any], dom_raw: pd.DataFrame | None = None) -> Dict[str, Any] | None:
    """v5.4 4大宏观标的跨资产组合总控（零参数过拟合，严格 T+1、扣单边 10bps）：
    - smart:     动态活跃等权 (单标上限 50%，空仓资金自动向活跃标的倾斜)
    - vote23:    稳健等权 4 标的 (各 25%，低回撤最低换手)
    - consensus: 风险平价 4 标的 (按 1/Vol60 周频分配风险预算)
    - rank756:   动态活跃风险平价 (按 1/Vol60 向活跃标的倾斜，单标上限 50%，推荐默认)
    - soft:      动态活跃等权 (单标上限 40%，攻守均衡)
    - binary:    4标的等权买入持有对照 (始终各 25%)
    每个主动引擎均完整支持：
    - 4 种闲置资金承接模式：0%现金 / +1.5%短债(_vt) / 50%十年国债≥MA60(_b50) / 100%十年国债≥MA60(_b100)；
    - <5% 无交易调仓缓冲带（_buf，仅过滤持续持仓微调，建仓与清仓永远立即执行）；
    - 渐进×飞刀×死区防阴跌 8 种底层风控组合。
    """
    core_keys = ["CSI300_ETF", "NDX", "GOLD", "OIL"]
    if not all(k in assets for k in core_keys):
        return None
    meta_map = {
        "CSI300_ETF": {"short": "A股510300", "name": "A股 沪深300ETF [510300]", "etf": "510300"},
        "NDX":        {"short": "纳指NDX",   "name": "美股 纳斯达克100 [QQQ]",  "etf": "QQQ / 513100"},
        "GOLD":       {"short": "黄金GC=F",  "name": "黄金 COMEX [GLD/518880]", "etf": "GLD / 518880"},
        "OIL":        {"short": "原油WTI",   "name": "原油 WTI [USO/162411]",   "etf": "USO / 501018"},
    }

    r_map: Dict[str, pd.Series] = {}
    sc_map: Dict[str, pd.Series] = {}
    v_map: Dict[str, pd.Series] = {}
    px_map: Dict[str, pd.Series] = {}
    for k in core_keys:
        a = assets[k]
        dt = pd.to_datetime(a["dates"])
        px = pd.Series(a["price"], index=dt, dtype=float)
        r = px.pct_change().fillna(0.0)
        if k == "OIL":
            r = r.clip(-0.30, 0.30)
        r_map[k] = r
        px_map[k] = px
        sc_map[k] = pd.Series(a["engines"]["smart"]["score"], index=dt, dtype=float)
        v_map[k] = (r.rolling(60, min_periods=20).std() * np.sqrt(252)).clip(lower=0.10)

    idx = pd.DatetimeIndex(sorted(set().union(*[s.index for s in r_map.values()])))
    idx = idx[idx >= "2008-01-02"]
    last_dt = idx[-1].date().isoformat()
    start_dt = idx[0].date().isoformat()
    wk_s = pd.Series(_week_end_mask(idx), index=idx)

    R = pd.DataFrame({k: r_map[k].reindex(idx).fillna(0.0) for k in core_keys}, index=idx)
    SC = pd.DataFrame({k: sc_map[k].reindex(idx).ffill() for k in core_keys}, index=idx)
    V = pd.DataFrame({k: v_map[k].reindex(idx).ffill().fillna(0.20) for k in core_keys}, index=idx).clip(lower=0.10)
    PX_NORM = pd.DataFrame({k: (px_map[k].reindex(idx).ffill() / float(px_map[k].dropna().iloc[0])) * 100.0 for k in core_keys}, index=idx)

    bond_info = _build_cn10y_bond_series(dom_raw, idx, wk_s)
    bond_r: pd.Series = bond_info["bond_r"]
    bond_px: pd.Series = bond_info["bond_px"]
    bond_ma60: pd.Series = bond_info["bond_ma60"]
    bond_bull_wk: pd.Series = bond_info["bond_bull_wk"]
    bond_cn10y: pd.Series = bond_info["cn10y"]
    bond_bull_f = bond_bull_wk.astype(float)

    inv_v = 1.0 / V
    rp_budget = inv_v.div(inv_v.sum(axis=1), axis=0)
    rp_budget_wk = rp_budget.where(wk_s, axis=0).ffill().fillna(0.25)

    bench_r = R.mean(axis=1)
    bench_nav = pd.Series(np.cumprod(1.0 + bench_r.to_numpy(dtype=float)), index=idx)

    def _get_pos_df(suf: str) -> pd.DataFrame:
        cols_d = {}
        for k in core_keys:
            a = assets[k]
            dt = pd.to_datetime(a["dates"])
            eng = a["engines"]["smart"]
            arr = eng.get("pos" + suf) or eng["pos"]
            cols_d[k] = pd.Series(arr, index=dt, dtype=float).reindex(idx).ffill().fillna(0.0) / 100.0
        return pd.DataFrame(cols_d, index=idx)

    def _alloc_weights(mode: str, P: pd.DataFrame) -> pd.DataFrame:
        if mode == "smart":  # 动态活跃等权 (单标上限 50%)
            W = P * 0.50
            over = W.sum(axis=1) > 1.0
            W.loc[over] = W.loc[over].div(W.loc[over].sum(axis=1), axis=0)
            return W
        if mode == "vote23":  # 稳健等权 25%
            return P * 0.25
        if mode == "consensus":  # 风险平价 1/Vol60
            return rp_budget_wk * P
        if mode == "rank756":  # 动态活跃风险平价 (上限 50%)
            W = (rp_budget_wk * 2.0 * P).clip(upper=0.50)
            over = W.sum(axis=1) > 1.0
            W.loc[over] = W.loc[over].div(W.loc[over].sum(axis=1), axis=0)
            return W
        if mode == "soft":  # 动态活跃等权 (上限 40%)
            W = P * 0.40
            over = W.sum(axis=1) > 1.0
            W.loc[over] = W.loc[over].div(W.loc[over].sum(axis=1), axis=0)
            return W
        # binary: 4-asset EW Buy & Hold
        return pd.DataFrame(0.25, index=idx, columns=core_keys)

    def _bt_port(W: pd.DataFrame, cash_apr: float, bond_ratio: float = 0.0) -> Tuple[pd.Series, Dict[str, Dict[str, float]]]:
        eff_w = W.shift(1).fillna(0.0)
        idle_sig = (1.0 - W.sum(axis=1)).clip(lower=0.0)
        if bond_ratio > 0.0:
            w_bond = idle_sig * bond_ratio * bond_bull_f
            eff_b = w_bond.shift(1).fillna(0.0)
            to_b = eff_b.diff().abs().fillna(0.0)
        else:
            eff_b = pd.Series(0.0, index=idx)
            to_b = pd.Series(0.0, index=idx)
        turnover = eff_w.diff().abs().fillna(0.0).sum(axis=1) + to_b
        cash_rem = (1.0 - eff_w.sum(axis=1) - eff_b).clip(lower=0.0)
        port_r = (eff_w * R).sum(axis=1) + eff_b * bond_r + cash_rem * (cash_apr / 252.0) - turnover * 0.001
        nav_s = pd.Series(np.cumprod(1.0 + port_r.to_numpy(dtype=float)), index=idx)

        def _st(s_d: str, e_d: str) -> Dict[str, float]:
            sr = port_r.loc[s_d:e_d]
            br = bench_r.loc[s_d:e_d]
            to = turnover.loc[s_d:e_d]
            if len(sr) < 20:
                return dict(trades=0, win_rate=0.0, pl=0.0, cagr=0.0, bh_cagr=0.0, sharpe=0.0, mdd=0.0, bh_mdd=0.0, ann_turn=0.0)
            sr_arr = sr.to_numpy(dtype=float)
            br_arr = br.to_numpy(dtype=float)
            m_ret = (1.0 + sr).resample("ME").prod() - 1.0
            m_arr = m_ret.to_numpy(dtype=float)
            wr = float((m_arr > 0).mean() * 100.0) if len(m_arr) else 0.0
            aw = float(m_arr[m_arr > 0].mean() * 100.0) if (m_arr > 0).any() else 0.0
            al = float(abs(m_arr[m_arr <= 0].mean()) * 100.0) if (m_arr <= 0).any() else 0.0
            pl = aw / al if al > 0 else 0.0
            eqc = np.cumprod(1.0 + sr_arr)
            bhc = np.cumprod(1.0 + br_arr)
            yrs = max(len(sr_arr) / 252.0, 1e-6)
            sr_std = float(np.std(sr_arr, ddof=1)) if len(sr_arr) > 1 else 0.0
            sr_mean = float(np.mean(sr_arr))
            return dict(
                trades=int(len(m_arr)),
                win_rate=round(wr, 1),
                pl=round(pl, 2),
                cagr=round(float((eqc[-1] ** (1.0 / yrs) - 1.0) * 100.0), 2),
                bh_cagr=round(float((bhc[-1] ** (1.0 / yrs) - 1.0) * 100.0), 2),
                sharpe=round(float((sr_mean * 252.0) / (sr_std * np.sqrt(252.0))) if sr_std > 0 else 0.0, 2),
                mdd=round(float(np.min(eqc / np.maximum.accumulate(eqc) - 1.0) * 100.0), 2),
                bh_mdd=round(float(np.min(bhc / np.maximum.accumulate(bhc) - 1.0) * 100.0), 2),
                ann_turn=round(float(to.mean() * 252.0), 1),
            )

        d_port: Dict[str, Dict[str, float]] = {}
        if start_dt < "2014-01-01":
            d_port["PRE"] = _st(start_dt, "2014-12-31")
        d_port["IS"] = _st(max(start_dt, "2015-01-01"), "2021-12-31")
        d_port["OOS"] = _st("2022-01-01", last_dt)
        d_port["ALL"] = _st(start_dt, last_dt)
        return nav_s, d_port

    col_to_idx = {k: i for i, k in enumerate(core_keys)}
    sec_shorts = [meta_map[k]["short"] for k in core_keys]
    sec_etfs = [meta_map[k]["etf"] for k in core_keys]
    sc_mean = SC.mean(axis=1)

    # Pre-fetch underlying position matrices for all 8 switch combinations
    P_cache = {suf: _get_pos_df(suf) for suf in ["", "_ma20", "_st", "_ma20_st", "_dz", "_ma20_dz", "_st_dz", "_ma20_st_dz"]}

    eng_defs = [
        ("smart",     "动态活跃等权 (单标上限50%)"),
        ("vote23",    "稳健等权 4标的 (各25%)"),
        ("consensus", "风险平价 4标的 (1/Vol60)"),
        ("rank756",   "动态活跃风险平价 (上限50%)"),
        ("soft",      "均衡活跃等权 (单标上限40%)"),
        ("binary",    "4标的等权买入持有 (对照)"),
    ]

    engines: Dict[str, Any] = {}
    default_w = None
    default_nav = None

    for ekey, elabel in eng_defs:
        eobj: Dict[str, Any] = {
            "label": elabel,
            "enter": 55.0,
            "exit": 45.0,
            "score": _clean_list(sc_mean, 1),
        }
        sufs = ["", "_ma20", "_st", "_ma20_st", "_dz", "_ma20_dz", "_st_dz", "_ma20_st_dz"] if ekey != "binary" else ["", "_ma20"]
        for suf in sufs:
            W = _alloc_weights(ekey, P_cache[suf])
            nav0, bt0 = _bt_port(W, 0.0, 0.0)
            nav_sh, bt_sh = _bt_port(W, 0.015, 0.0)
            tot_pos = _clean_list(W.sum(axis=1) * 100.0, 0)
            eobj[f"pos{suf}"] = tot_pos
            eobj[f"nav{suf}"] = _clean_list(nav0, 3)
            eobj[f"nav_vt{suf}"] = _clean_list(nav_sh, 3)
            eobj[f"holdings{suf}"] = _encode_holdings_daily(W, col_to_idx)
            eobj[f"backtest{suf}"] = bt0
            eobj[f"backtest_vt{suf}"] = bt_sh

            if ekey != "binary":
                nav_b50, bt_b50 = _bt_port(W, 0.015, 0.50)
                nav_b100, bt_b100 = _bt_port(W, 0.015, 1.00)
                eobj[f"nav_b50{suf}"] = _clean_list(nav_b50, 3)
                eobj[f"nav_b100{suf}"] = _clean_list(nav_b100, 3)
                eobj[f"backtest_b50{suf}"] = bt_b50
                eobj[f"backtest_b100{suf}"] = bt_b100

                W_buf = _apply_rebal_buffer_4(W, 0.05)
                nav0_b, bt0_b = _bt_port(W_buf, 0.0, 0.0)
                nav_sh_b, bt_sh_b = _bt_port(W_buf, 0.015, 0.0)
                nav_b50_b, bt_b50_b = _bt_port(W_buf, 0.015, 0.50)
                nav_b100_b, bt_b100_b = _bt_port(W_buf, 0.015, 1.00)
                eobj[f"pos_buf{suf}"] = _clean_list(W_buf.sum(axis=1) * 100.0, 0)
                eobj[f"holdings_buf{suf}"] = _encode_holdings_daily(W_buf, col_to_idx)
                eobj[f"nav_buf{suf}"] = _clean_list(nav0_b, 3)
                eobj[f"nav_vt_buf{suf}"] = _clean_list(nav_sh_b, 3)
                eobj[f"nav_b50_buf{suf}"] = _clean_list(nav_b50_b, 3)
                eobj[f"nav_b100_buf{suf}"] = _clean_list(nav_b100_b, 3)
                eobj[f"backtest_buf{suf}"] = bt0_b
                eobj[f"backtest_vt_buf{suf}"] = bt_sh_b
                eobj[f"backtest_b50_buf{suf}"] = bt_b50_b
                eobj[f"backtest_b100_buf{suf}"] = bt_b100_b

                if ekey == "rank756" and suf == "_ma20_st":
                    default_w = W_buf
                    default_nav = nav_b100_b
        engines[ekey] = eobj

    assert default_w is not None and default_nav is not None
    obs_list: List[Dict[str, Any]] = []
    for k in core_keys:
        m = meta_map[k]
        w_s = default_w[k] * 100.0
        sc_s = SC[k]
        v_s = V[k] * 100.0
        p_sig = P_cache["_ma20_st"][k] * 100.0
        lat_w = float(w_s.iloc[-1])
        lat_sc = float(sc_s.iloc[-1]) if pd.notna(sc_s.iloc[-1]) else 50.0
        lat_v = float(v_s.iloc[-1]) if pd.notna(v_s.iloc[-1]) else 20.0
        lat_ps = float(p_sig.iloc[-1])
        obs_list.append({
            "id": k,
            "name": m["name"],
            "short": m["short"],
            "etf": m["etf"],
            "idx_code": assets[k]["code"],
            "source": "跨市场",
            "unit": "%",
            "desc": f"【组合底层标的】{m['name']}（实盘参考 {m['etf']}）。单标的信号仓位 {int(round(lat_ps))}%，当前组合建议权重 {int(round(lat_w))}%，60日年化波动率 {lat_v:.1f}%。",
            "threshold_text": f"分{lat_sc:.0f}·波{lat_v:.0f}%",
            "driver_txt": f"单标信号 {int(round(lat_ps))}% · 60日波动 {lat_v:.1f}%",
            "threshold_num": 55.0,
            "pass_dir": "gt",
            "aux_only": False,
            "latest": round(lat_sc, 1),
            "chg20": round(float(sc_s.iloc[-1] - sc_s.iloc[-21]), 1) if len(sc_s) > 21 and pd.notna(sc_s.iloc[-1]) and pd.notna(sc_s.iloc[-21]) else 0.0,
            "ok": bool(lat_w > 0.5),
            "ok_series": [1 if v > 0.5 else 0 for v in w_s.to_numpy()],
            "soft_series": _clean_list(sc_s, 0),
            "rank_series": _clean_list(p_sig, 0),
            "rank756_series": _clean_list(sc_s, 0),
            "weight_series": _clean_list(w_s, 0),
            "px_series": _clean_list(PX_NORM[k], 1),
            "series": _clean_list(w_s, 1),
            "latest_comp": round(lat_sc, 1),
            "latest_macro": int(round(lat_sc)),
            "latest_rs_rank": int(round(lat_ps)),
            "latest_weight": int(round(lat_w)),
        })

    # 第 5 行辅助参考：十年国债 ETF (511260) 闲置资金承接趋势锚（严格 aux_only=True，不计入4标的均分）
    b_dev_ma60 = ((bond_px / bond_ma60 - 1.0) * 100.0).replace([np.inf, -np.inf], np.nan)
    b_lat_px = float(bond_px.dropna().iloc[-1]) if bond_px.notna().any() else 100.0
    b_lat_ma60 = float(bond_ma60.dropna().iloc[-1]) if bond_ma60.notna().any() else 100.0
    b_lat_y = float(bond_cn10y.dropna().iloc[-1]) if bond_cn10y.notna().any() else 1.7
    b_lat_bull = bool(bond_bull_wk.iloc[-1])
    b_chg20 = float((bond_px.iloc[-1] / bond_px.iloc[-21] - 1.0) * 100.0) if len(bond_px) > 21 and pd.notna(bond_px.iloc[-1]) and pd.notna(bond_px.iloc[-21]) and bond_px.iloc[-21] > 0 else 0.0
    obs_list.append({
        "id": "CN10B_REF",
        "name": "十年国债ETF [511260] (闲置承接)",
        "short": "十年债511260",
        "etf": "511260",
        "idx_code": "511260.SS",
        "source": "国内",
        "unit": "%",
        "desc": (
            f"【闲置资金跷跷板引擎】国泰上证10年期国债ETF（511260，2017-08前由中债10Y全收益净费拼接）。"
            f"现价 {b_lat_px:.3f} vs MA60 {b_lat_ma60:.3f}（{'🟢 站上MA60·闲置承接开启' if b_lat_bull else '🟡 跌破MA60·退回511360短债'}），"
            f"当前10Y国债到期收益率约 {b_lat_y:.2f}%。绝不挤占 4 标的进攻仓位，仅承接空仓闲置资金。"
        ),
        "threshold_text": f"≥MA60 · 10Y={b_lat_y:.2f}%",
        "driver_txt": f"现价 {b_lat_px:.2f} / MA60 {b_lat_ma60:.2f} · 10Y={b_lat_y:.2f}%",
        "threshold_num": 0.0,
        "pass_dir": "gt",
        "aux_only": True,
        "latest": round(float(b_dev_ma60.iloc[-1]) if pd.notna(b_dev_ma60.iloc[-1]) else 0.0, 2),
        "chg20": round(b_chg20, 2),
        "ok": b_lat_bull,
        "ok_series": [1 if v else 0 for v in bond_bull_wk.to_numpy()],
        "soft_series": [100 if v else 0 for v in bond_bull_wk.to_numpy()],
        "rank_series": [100 if v else 0 for v in bond_bull_wk.to_numpy()],
        "rank756_series": [100 if v else 0 for v in bond_bull_wk.to_numpy()],
        "weight_series": [0] * len(idx),
        "px_series": _clean_list((bond_px / float(bond_px.dropna().iloc[0])) * 100.0, 1) if bond_px.notna().any() else [100.0] * len(idx),
        "series": _clean_list(b_dev_ma60, 2),
        "latest_comp": 100 if b_lat_bull else 0,
        "latest_macro": 100 if b_lat_bull else 0,
        "latest_rs_rank": 100 if b_lat_bull else 0,
        "latest_weight": 0,
    })

    nav_vol20 = default_nav.pct_change().rolling(20, min_periods=10).std() * np.sqrt(252)
    nav_rsi = calc_rsi(default_nav, 14)
    nav_bias = (default_nav / default_nav.rolling(20, min_periods=10).mean() - 1.0) * 100.0
    latest_h = _decode_holdings_str(engines["rank756"]["holdings_buf_ma20_st"][-1], sec_shorts)
    idle_now = max(0, 100 - int(round(float(default_w.iloc[-1].sum() * 100.0))))
    idle_dest_now = f"十年债511260 {idle_now}%" if (b_lat_bull and idle_now > 0) else f"短债511360 {idle_now}%"

    return {
        "code": "MACRO-4+BOND",
        "name": "4大标的跨资产组合总控 (A股·纳指·黄金·原油 + 闲置十年国债)",
        "short_name": "🌐 组合总控",
        "is_rotation": True,
        "is_portfolio": True,
        "dims": 4,
        "dates": [d.strftime("%Y-%m-%d") for d in idx],
        "price": _clean_list(default_nav, 3),
        "ma20": _clean_list(default_nav.rolling(20, min_periods=10).mean(), 3),
        "ma60": _clean_list(default_nav.rolling(60, min_periods=20).mean(), 3),
        "score": engines["rank756"]["score"],
        "pos": engines["rank756"]["pos_buf_ma20_st"],
        "pos_vt": engines["rank756"]["pos_buf_ma20_st"],
        "rsi14": _clean_list(nav_rsi, 1),
        "bias20": _clean_list(nav_bias, 2),
        "guidance": ASSET_GUIDANCE["PORTFOLIO"],
        "rotation": {
            "bench_name": "4标的等权买入持有",
            "bench_nav": _clean_list(bench_nav, 3),
            "sector_keys": core_keys,
            "sector_shorts": sec_shorts,
            "sector_etfs": sec_etfs,
            "broad_valve_pos": engines["rank756"]["pos"],
            "broad_valve_pos_ma20": engines["rank756"]["pos_ma20"],
            "broad_valve_pos_st": engines["rank756"]["pos_st"],
            "broad_valve_pos_ma20_st": engines["rank756"]["pos_ma20_st"],
            "broad_valve_score": engines["rank756"]["score"],
            "bond_bull": [1 if v else 0 for v in bond_bull_wk.to_numpy()],
            "bond_px": _clean_list(bond_px, 3),
            "bond_ma60": _clean_list(bond_ma60, 3),
            "bond_cn10y": _clean_list(bond_cn10y, 2),
            "bond_etf": "511260",
            "short_etf": "511360",
            "bond_splice_date": bond_info["splice_date"],
            "top_k": 4,
            "rank_buf": 0,
            "rebal_rule": "严格同步 4 大宏观标的信号 · 闲置资金按 ≥MA60 切换 511260 十年国债 / 511360 短融",
        },
        "latest": {
            "date": last_dt,
            "price": round(float(default_nav.iloc[-1]), 3),
            "chg1d": round(float(default_nav.pct_change().iloc[-1] * 100.0), 2),
            "score": round(float(engines["rank756"]["score"][-1] or 0.0), 1),
            "pos": int(round(float(default_w.iloc[-1].sum() * 100.0))),
            "pos_vt": int(round(float(default_w.iloc[-1].sum() * 100.0))),
            "stop_state": 0,
            "stop_px": None,
            "rsi14": round(float(nav_rsi.iloc[-1]), 1) if pd.notna(nav_rsi.iloc[-1]) else 50.0,
            "bias20": round(float(nav_bias.iloc[-1]), 2) if pd.notna(nav_bias.iloc[-1]) else 0.0,
            "vol20": round(float(nav_vol20.iloc[-1] * 100.0), 1) if pd.notna(nav_vol20.iloc[-1]) else 0.0,
            "euphoria_tripped": False,
            "is_midweek": bool(idx[-1].weekday() < 4),
            "fuse_note": f"当前配比: {latest_h} | 闲置承接: {idle_dest_now}",
        },
        "observables": obs_list,
        "engines": engines,
        "backtest": engines["rank756"]["backtest_b100_buf_ma20_st"],
    }


def _attach_freshness_metadata(
    assets: Dict[str, Any],
    dom_raw: pd.DataFrame,
    ovs_raw: pd.DataFrame,
    sec_raw: pd.DataFrame,
) -> Dict[str, Any]:
    """
    基于未做 ffill 的原始 CSV 非空最新日期，按各指标原生频率（日更 / T-1日更 / 周更 / 月更）
    为全部 6 个标的的每一个观测点与细分行业打上真实新鲜度标签，彻底杜绝 ffill 掩盖抓取失败。
    """
    def _last_dt(df: pd.DataFrame, col: str) -> pd.Timestamp | None:
        if df is None or df.empty or col not in df.columns:
            return None
        s = df[col].dropna()
        return s.index.max() if not s.empty else None

    # (source_tag, [col_names], cadence)
    # cadence: 'daily' (same-day market price), 'daily_t1' (T-1 / FRED daily / cross-TZ), 'weekly', 'monthly'
    OBS_SRC_MAP: Dict[str, Tuple[str, List[str], str]] = {
        "rmb_dev":         ("ovs", ["USDCNH"], "daily_t1"),
        "if_basis":        ("dom", ["IF_MAIN_CLOSE", "HS300_CLOSE"], "daily"),
        "us_m2":           ("ovs", ["US_M2"], "monthly"),
        "us_m2_acc":       ("ovs", ["US_M2"], "monthly"),
        "vol_ratio":       ("dom", ["HS300_AMT"], "daily"),
        "cn_us_sprd":      ("mix", ["dom:CN10Y", "ovs:DGS10"], "daily_t1"),
        "cn_m1_chg":       ("dom", ["CN_M1_YOY"], "monthly"),
        "cn_vol_cool_ref": ("dom", ["HS300_CLOSE"], "daily"),
        "nfci":            ("ovs", ["NFCI"], "weekly"),
        "net_liq":         ("ovs", ["WALCL", "WTREGEN", "RRPONTSYD"], "weekly"),
        "hs300_style_ref": ("dom", ["ZZ1000_CLOSE", "HS300_CLOSE"], "daily"),
        "fdr007_ref":      ("dom", ["FDR007"], "daily_t1"),
        "cn_ebs":          ("dom", ["CN_EBS"], "daily_t1"),
        "margin_mom":      ("dom", ["MARGIN_SH"], "daily_t1"),
        "spy_rsp_lt":      ("ovs", ["SPY", "RSP"], "daily"),
        "spy_rsp_ref":     ("ovs", ["SPY", "RSP"], "daily"),
        "cu_au":           ("ovs", ["COPPER", "GOLD"], "daily"),
        "vix_dev":         ("ovs", ["VIX"], "daily"),
        "eem_spy":         ("ovs", ["EEM", "SPY"], "daily"),
        "eem_spy_ref":     ("ovs", ["EEM", "SPY"], "daily"),
        "iwm_spy":         ("ovs", ["IWM", "SPY"], "daily"),
        "iwm_spy_inv":     ("ovs", ["IWM", "SPY"], "daily"),
        "real10":          ("ovs", ["REAL10Y"], "daily_t1"),
        "move":            ("ovs", ["MOVE"], "daily"),
        "move_up_ref":     ("ovs", ["MOVE"], "daily"),
        "vix_term":        ("ovs", ["VIX", "VIX3M"], "daily"),
        "vix_term_ref":    ("ovs", ["VIX", "VIX3M"], "daily"),
        "hyg_ief_ref":     ("ovs", ["HYG", "IEF"], "daily"),
        "t10y2y_ref":      ("ovs", ["T10Y2Y"], "daily_t1"),
        "xop_oil_ref":     ("ovs", ["XOP", "OIL"], "daily"),
        "xop_oil":         ("ovs", ["XOP", "OIL"], "daily"),
        "spy_rsp":         ("ovs", ["SPY", "RSP"], "daily"),
        "ndx_spx":         ("ovs", ["NDX", "SPX"], "daily"),
        "vix_level":       ("ovs", ["VIX"], "daily"),
        "gdx_gld":         ("ovs", ["GDX", "GLD"], "daily"),
        "crack_z":         ("ovs", ["RBOB", "OIL"], "daily"),
        "rbob_crack":      ("ovs", ["RBOB", "OIL"], "daily"),
        "dxy_mom":         ("ovs", ["DXY"], "daily"),
        "dxy":             ("ovs", ["DXY"], "daily"),
        "gold_silver_ref": ("ovs", ["GLD", "SLV"], "daily"),
        "sox_spx":         ("ovs", ["SOX", "SPX"], "daily"),
        "diesel_crack":    ("ovs", ["HO", "OIL"], "daily"),
        "uso_usl":         ("ovs", ["USO", "USL"], "daily"),
        "oil_mom60_ref":   ("ovs", ["OIL"], "daily"),
    }

    CADENCE_RULES = {
        # (short_freq, fresh_max_days, warn_max_days, label)
        "daily":    ("日", 0, 4, "日更"),
        "daily_t1": ("日", 3, 7, "日更(T-1)"),
        "weekly":   ("周", 10, 18, "周更"),
        "monthly":  ("月", 42, 65, "月更"),
    }

    ASSET_PRICE_MAP = {
        "CSI300_ETF": ("dom", "ETF510300_CLOSE", "沪深300ETF现价"),
        "NDX":        ("ovs", "NDX", "纳指现价"),
        "GOLD":       ("ovs", "GOLD", "黄金现价"),
        "OIL":        ("ovs", "OIL", "原油现价"),
    }

    global_warn = 0
    global_stale = 0
    global_issues: List[str] = []

    for akey, asset in assets.items():
        ref_str = asset.get("latest", {}).get("date")
        if not ref_str:
            continue
        ref_dt = pd.Timestamp(ref_str)
        cnt_f, cnt_w, cnt_s = 0, 0, 0
        issues: List[str] = []

        # 额外体检标的主价格列，防止主价格抓取失败被跳过却误报“全量已最新”
        if akey in ASSET_PRICE_MAP:
            p_src, p_col, p_lbl = ASSET_PRICE_MAP[akey]
            p_df = dom_raw if p_src == "dom" else ovs_raw
            p_dt = _last_dt(p_df, p_col)
            if p_dt is None:
                cnt_s += 1
                issues.append(f"{p_lbl}(缺失)")
            else:
                p_lag = max(0, int((ref_dt - p_dt).days))
                if p_lag > 4:
                    cnt_s += 1
                    issues.append(f"{p_lbl}({p_dt.strftime('%m-%d')}!)")
                elif p_lag > 0:
                    cnt_w += 1
                    issues.append(f"{p_lbl}({p_dt.strftime('%m-%d')})")

        if akey == "PORTFOLIO":
            b_dt = _last_dt(dom_raw, "ETF511260_CLOSE")
            dom_ref = _last_dt(dom_raw, "HS300_CLOSE")
            b_str = b_dt.strftime("%Y-%m-%d") if b_dt is not None else ref_str
            b_lag = max(0, int((dom_ref - b_dt).days)) if (b_dt is not None and dom_ref is not None) else 0
            b_fresh = "fresh" if b_lag <= 4 else ("warn" if b_lag <= 7 else "stale")
            asset["fresh_summary"] = {
                "total": len(asset.get("observables", [])),
                "fresh": len(asset.get("observables", [])) - (0 if b_fresh == "fresh" else 1),
                "warn": 1 if b_fresh == "warn" else 0,
                "stale": 1 if b_fresh == "stale" else 0,
                "issues": [] if b_fresh == "fresh" else [f"511260({b_str})"],
            }
            for o in asset.get("observables", []):
                if o.get("id") == "CN10B_REF":
                    o["data_date"] = b_str
                    o["data_freq"] = "日"
                    o["fresh"] = b_fresh
                    o["fresh_lag"] = b_lag
                    o["fresh_note"] = f"十年国债ETF 511260 实盘前复权净值同步至 {b_str}"
                else:
                    o["data_date"] = ref_str
                    o["data_freq"] = "日"
                    o["fresh"] = "fresh"
                    o["fresh_lag"] = 0
                    o["fresh_note"] = f"联动4大底层标的实时同步至 {ref_str}"
            continue

        # 额外体检美股轮动关键宏观驱动列 T10Y2Y（防止 FRED 漏更新被行业价格掩盖）
        if akey == "US_ROTATION":
            t_dt = _last_dt(ovs_raw, "T10Y2Y")
            if t_dt is None:
                cnt_s += 1
                issues.append("T10Y2Y(缺失)")
            else:
                t_lag = max(0, int((ref_dt - t_dt).days))
                if t_lag > 7:
                    cnt_s += 1
                    issues.append(f"T10Y2Y({t_dt.strftime('%m-%d')}!)")
                elif t_lag > 3:
                    cnt_w += 1
                    issues.append(f"T10Y2Y({t_dt.strftime('%m-%d')})")

        for o in asset.get("observables", []):
            oid = o["id"]
            if akey == "CN_ROTATION":
                src_tag, cols, cad = "sec", [f"{oid}_CLOSE"], "daily"
            elif akey == "US_ROTATION":
                src_tag, cols, cad = "ovs", [oid], "daily"
            else:
                src_tag, cols, cad = OBS_SRC_MAP.get(oid, ("ovs", [], "daily_t1"))
                if akey == "CSI300_ETF" and src_tag == "ovs" and cad == "daily":
                    cad = "daily_t1"

            if src_tag == "mix":
                col_dts: List[Tuple[str, pd.Timestamp | None]] = []
                for spec_c in cols:
                    sub_src, sub_col = spec_c.split(":", 1)
                    sub_df = dom_raw if sub_src == "dom" else (sec_raw if sub_src == "sec" else ovs_raw)
                    col_dts.append((sub_col, _last_dt(sub_df, sub_col)))
            else:
                src_df = dom_raw if src_tag == "dom" else (sec_raw if src_tag == "sec" else ovs_raw)
                col_dts = [(c, _last_dt(src_df, c)) for c in cols]
            valid_dts = [d for _, d in col_dts if d is not None]
            freq_s, f_max, w_max, freq_lbl = CADENCE_RULES[cad]

            if not valid_dts or len(valid_dts) < len(cols):
                miss = [c for c, d in col_dts if d is None]
                o["data_date"] = "-"
                o["data_freq"] = freq_s
                o["fresh"] = "stale"
                o["fresh_lag"] = 999
                o["fresh_note"] = f"数据源缺失：{','.join(miss)} 无有效历史记录"
                cnt_s += 1
                issues.append(f"{o.get('short') or o['name']}(缺失)")
                continue

            min_dt = min(valid_dts)
            lag_days = max(0, int((ref_dt - min_dt).days))
            dt_iso = min_dt.date().isoformat()
            if lag_days <= f_max:
                st = "fresh"
                cnt_f += 1
                verdict = "已最新"
            elif lag_days <= w_max:
                st = "warn"
                cnt_w += 1
                verdict = f"落后基准日 {lag_days}天（待同步/重刷）"
                issues.append(f"{o.get('short') or o['name']}({dt_iso[5:]})")
            else:
                st = "stale"
                cnt_s += 1
                verdict = f"明显过期！落后 {lag_days}天（请检查更新接口）"
                issues.append(f"{o.get('short') or o['name']}({dt_iso[5:]}!)")

            # Bottleneck detail if multi-column ratio/spread has mismatched dates
            detail = ""
            if len(col_dts) > 1:
                uniq = {d.date().isoformat() for _, d in col_dts if d is not None}
                if len(uniq) > 1:
                    detail = "｜分项:" + "/".join(f"{c}:{d.strftime('%m-%d')}" for c, d in col_dts if d is not None)

            o["data_date"] = dt_iso
            o["data_freq"] = freq_s
            o["fresh"] = st
            o["fresh_lag"] = lag_days
            o["fresh_note"] = f"原始数据至 {dt_iso}（{freq_lbl} · {verdict}）{detail}"

        asset["fresh_summary"] = {
            "total": len(asset.get("observables", [])),
            "fresh": cnt_f,
            "warn": cnt_w,
            "stale": cnt_s,
            "issues": issues[:8],
        }
        global_warn += cnt_w
        global_stale += cnt_s
        if issues:
            global_issues.append(f"{asset['short_name']}: {', '.join(issues[:4])}{'…' if len(issues) > 4 else ''}")

    return {
        "warn": global_warn,
        "stale": global_stale,
        "ok": (global_warn == 0 and global_stale == 0),
        "issues": global_issues,
    }


def compute_dashboard_payload(data_dir: Path) -> Dict[str, Any]:
    dom_path = data_dir / "a_share_domestic_data.csv"
    ovs_path = data_dir / "overseas_market_data.csv"

    dom_raw = pd.read_csv(dom_path, index_col=0, parse_dates=True).sort_index() if dom_path.exists() else pd.DataFrame()
    ovs_raw = pd.read_csv(ovs_path, index_col=0, parse_dates=True).sort_index()

    dom_last = dom_raw["HS300_CLOSE"].dropna().index.max().date().isoformat() if not dom_raw.empty and "HS300_CLOSE" in dom_raw.columns else "-"
    ovs_last = ovs_raw["SPX"].dropna().index.max().date().isoformat() if "SPX" in ovs_raw.columns else "-"

    ovs = ovs_raw.ffill()

    # 清洗负油价异常（如 2020-04-20 CL=F=-37.63），杜绝 252 日跨资产比率污染
    oil_clean = ovs_raw["OIL"].where(ovs_raw["OIL"] > 1.0).ffill()

    # 通用海外宏观与跨资产因果序列
    net_liq = (ovs["WALCL"] / 1000.0) - (ovs["WTREGEN"] / 1000.0) - ovs["RRPONTSYD"].fillna(0.0)
    net_liq_chg60 = net_liq / net_liq.shift(60) - 1.0
    m2_chg60 = ovs["US_M2"] / ovs["US_M2"].shift(60) - 1.0
    real10_chg60 = ovs["REAL10Y"] - ovs["REAL10Y"].shift(60)
    dxy_mom60 = ovs["DXY"] / ovs["DXY"].shift(60) - 1.0
    vix_term = ovs["VIX"] / ovs["VIX3M"]
    avail_sec = [c for c in SECTORS if c in ovs.columns]
    breadth60 = pd.DataFrame({c: ovs[c] > ovs[c].rolling(60).mean() for c in avail_sec}).mean(axis=1)
    xop_oil_mom60 = (ovs["XOP"] / oil_clean) / (ovs["XOP"] / oil_clean).shift(60) - 1.0
    sox_spx_rel60 = (ovs["SOX"] / ovs["SPX"]) / (ovs["SOX"] / ovs["SPX"]).shift(60) - 1.0
    eem_spy_mom60 = (ovs["EEM"] / ovs["SPY"]) / (ovs["EEM"] / ovs["SPY"]).shift(60) - 1.0
    iwm_spy_mom60 = (ovs["IWM"] / ovs["SPY"]) / (ovs["IWM"] / ovs["SPY"]).shift(60) - 1.0
    crack = ovs["RBOB"] * 42.0 - oil_clean
    crack_z = (crack - crack.rolling(252, min_periods=126).mean()) / crack.rolling(252, min_periods=126).std()
    diesel_crack = ovs["HO"] * 42.0 - oil_clean
    diesel_dev = diesel_crack / diesel_crack.rolling(120, min_periods=60).mean() - 1.0
    nfci_chg60 = ovs["NFCI"] - ovs["NFCI"].shift(60)
    move_dev = ovs["MOVE"] / ovs["MOVE"].rolling(60, min_periods=30).mean() - 1.0
    gdx_gld_dev = (ovs["GDX"] / ovs["GLD"]) / (ovs["GDX"] / ovs["GLD"]).rolling(60, min_periods=30).mean() - 1.0
    rmb_dev_all = ovs["USDCNH"] / ovs["USDCNH"].rolling(60, min_periods=30).mean() - 1.0
    oil_mom60 = oil_clean / oil_clean.shift(60) - 1.0

    # 辅盘参考特征（不计入任何综合打分，仅展示供人工判断）
    spy_rsp_mom60 = (ovs["SPY"] / ovs["RSP"]) / (ovs["SPY"] / ovs["RSP"]).shift(60) - 1.0
    ndx_spx_mom60 = (ovs["NDX"] / ovs["SPX"]) / (ovs["NDX"] / ovs["SPX"]).shift(60) - 1.0
    vix_level = ovs["VIX"]
    gold_silver_z = (ovs["GLD"] / ovs["SLV"]) / (ovs["GLD"] / ovs["SLV"]).rolling(252, min_periods=126).mean() - 1.0
    uso_usl_mom60 = (ovs["USO"] / ovs["USL"]) / (ovs["USO"] / ovs["USL"]).shift(60) - 1.0

    # 纯美股交易日轴特征（剔除周末行 + FRED H.15 利率严格 T-1 交易日滞后，用于升级后的 NDX C3_allstar 与 A股 M3_china_macro 及辅盘参考）
    us_td_idx = ovs_raw.index[ovs_raw["SPX"].notna()]
    us_td = ovs_raw.ffill().reindex(us_td_idx)
    r10_td = us_td["REAL10Y"].shift(1)
    dgs10_td = us_td["DGS10"].shift(1)
    t10y2y_td = us_td["T10Y2Y"].shift(1)
    net_liq_td = (us_td["WALCL"] / 1000.0) - (us_td["WTREGEN"] / 1000.0) - us_td["RRPONTSYD"].fillna(0.0)
    m2_td_g60 = us_td["US_M2"] / us_td["US_M2"].shift(60) - 1.0
    us_m2_acc_td = m2_td_g60 - m2_td_g60.shift(60)
    spy_rsp_td = (us_td["SPY"] / us_td["RSP"]) / (us_td["SPY"] / us_td["RSP"]).shift(60) - 1.0
    cu_au_td = (us_td["COPPER"] / us_td["GOLD"]) / (us_td["COPPER"] / us_td["GOLD"]).shift(60) - 1.0
    real10_chg60_td = r10_td - r10_td.shift(60)
    net_liq_chg60_td = net_liq_td / net_liq_td.shift(60) - 1.0
    move_dev_td = us_td["MOVE"] / us_td["MOVE"].rolling(60, min_periods=30).mean() - 1.0
    vix_dev_td = us_td["VIX"] / us_td["VIX"].rolling(60, min_periods=30).mean() - 1.0
    rmb_dev_td = us_td["USDCNH"] / us_td["USDCNH"].rolling(60, min_periods=30).mean() - 1.0
    sox_spx_td = (us_td["SOX"] / us_td["SPX"]) / (us_td["SOX"] / us_td["SPX"]).shift(60) - 1.0
    eem_spy_td = (us_td["EEM"] / us_td["SPY"]) / (us_td["EEM"] / us_td["SPY"]).shift(60) - 1.0
    vix_term_td = us_td["VIX"] / us_td["VIX3M"]
    ndx_spx_td = (us_td["NDX"] / us_td["SPX"]) / (us_td["NDX"] / us_td["SPX"]).shift(60) - 1.0
    hyg_ief_td = (us_td["HYG"] / us_td["IEF"]) / (us_td["HYG"] / us_td["IEF"]).shift(60) - 1.0
    t10y2y_chg60_td = t10y2y_td - t10y2y_td.shift(60)

    # 黑天鹅宏观红灯（双灯齐亮触发 50% 风险资产仓位锁；2018 前以 TEDRATE>1.0% + HYG/IEF 60日<-5% 无缝衔接压测）
    sofr_iorb_bp = (ovs["SOFR"].ffill() - ovs["IORB"].ffill()) * 100.0
    ccc_chg60 = ovs["CCC_OAS"].ffill() - ovs["CCC_OAS"].ffill().shift(60)
    hyg_ief_r = (ovs["HYG"] / ovs["IEF"]).ffill()
    hyg_ief_chg60 = (hyg_ief_r / hyg_ief_r.shift(60) - 1.0) * 100.0
    credit_stress = ccc_chg60.gt(2.0).where(ccc_chg60.notna(), hyg_ief_chg60.lt(-5.0))
    funding_stress = sofr_iorb_bp > 10.0
    if "TEDRATE" in ovs.columns and ovs["TEDRATE"].notna().any():
        funding_stress = funding_stress.where(sofr_iorb_bp.notna(), ovs["TEDRATE"].ffill() > 1.0)
    blackswan_all = (funding_stress & credit_stress).fillna(False)

    assets: Dict[str, Any] = {}

    # ==================== 1. A股 (510300.SS · M3_china_macro 6维本土+跨境正交 · 2008起19年回测) ====================
    if not dom_raw.empty and "ETF510300_CLOSE" in dom_raw.columns:
        a_warm_idx = dom_raw.index[dom_raw["HS300_CLOSE"].notna()]
        a_days = a_warm_idx[a_warm_idx >= "2008-01-02"]
        px_a_full = dom_raw["ETF510300_CLOSE"].reindex(a_warm_idx).ffill(limit=1)
        px_a = px_a_full.reindex(a_days)
        hs300_full = dom_raw["HS300_CLOSE"].reindex(a_warm_idx)
        hs300_a = hs300_full.reindex(a_days)
        hs300_amt_full = dom_raw["HS300_AMT"].reindex(a_warm_idx)
        if_main_full = dom_raw["IF_MAIN_CLOSE"].reindex(a_warm_idx)
        cn_ebs_full = dom_raw["CN_EBS"].ffill().reindex(a_warm_idx) * 100.0
        cn_ebs_a = cn_ebs_full.reindex(a_days)
        cn_pe_a = dom_raw["A_MEDIAN_PE_TTM"].dropna().shift(1).reindex(dom_raw.index).ffill().reindex(a_days)

        # 自然日 T-1 asof 对齐（在完整预热轴上对齐，确保 2008-01-02 即具备完整 756 日滚动分位预热）
        rmb_dev_full = _align_asof_lag1(rmb_dev_td, a_warm_idx)
        sox_spx_full = _align_asof_lag1(sox_spx_td, a_warm_idx)
        rmb_dev = rmb_dev_full.reindex(a_days)
        sox_spx_a = sox_spx_full.reindex(a_days)
        # 保留供 A股行业轮动复用的美元宏观序列
        m2_a_chg = _align_asof_lag1(m2_chg60, a_days)
        nfci_a_chg = _align_asof_lag1(nfci_chg60, a_days)
        nl_a_chg = _align_asof_lag1(net_liq_chg60, a_days)
        bs_a = _align_asof_lag1(blackswan_all.astype(float), a_days).fillna(0.0) > 0.5

        if_basis_full = if_main_full / hs300_full - 1.0
        vol_ratio_full = hs300_amt_full / hs300_amt_full.rolling(20, min_periods=10).mean()
        vol_ratio_a = vol_ratio_full.reindex(a_days)

        # 中美10Y利差 60日变动（中债登 T-1 滞后 - 美债 DGS10 H.15 T-1 + 跨时区 T-1 对齐）
        cn10y_t1_full = dom_raw["CN10Y"].dropna().reindex(a_warm_idx, method="ffill").shift(1) if "CN10Y" in dom_raw.columns else pd.Series(np.nan, index=a_warm_idx)
        us10_t1_full = _align_asof_lag1(dgs10_td, a_warm_idx)
        sprd_full = cn10y_t1_full - us10_t1_full
        cn_us_sprd_full = sprd_full - sprd_full.shift(60)

        # 中国 M1 同比 60日边际变动（数据入库已严格施加 +45 自然日发布滞后，零未来函数）
        if "CN_M1_YOY" in dom_raw.columns and dom_raw["CN_M1_YOY"].notna().any():
            cn_m1_full = dom_raw["CN_M1_YOY"].dropna().reindex(a_warm_idx, method="ffill")
            cn_m1_chg_full = cn_m1_full - cn_m1_full.shift(60)
        else:
            cn_m1_chg_full = pd.Series(np.nan, index=a_warm_idx)

        a_specs = [
            ("rmb_dev",    "离岸人民币偏离 MA60",          "国外", rmb_dev_full,    rmb_dev_full < 0.0,    "%",  "< 0% (升值)",       0.0, "lt", 100.0, 2, None),
            ("if_basis",   "中金所 IF 主力期指基差率",      "国内", if_basis_full,   if_basis_full < 0.0,   "%",  "< 0% (贴水情绪底)", 0.0, "lt", 100.0, 2, None),
            ("vol_ratio",  "沪深300 成交额 20日量比",       "国内", vol_ratio_full,  vol_ratio_full > 1.0,  "倍", "> 1.0 (放量进场)",  1.0, "gt", 1.0,   2, None),
            ("cn_us_sprd", "中美10Y利差 60日变动 (T-1)",    "跨市", cn_us_sprd_full, cn_us_sprd_full > 0.0, "%",  "> 0% (利差走阔)",   0.0, "gt", 1.0,   2, None),
            ("cn_m1_chg",  "中国M1同比 60日变动 (+45d)",    "国内", cn_m1_chg_full,  cn_m1_chg_full > 0.0,  "%",  "> 0% (信用活化)",   0.0, "gt", 1.0,   2, None),
            ("sox_spx",    "费城半导体/标普 SOX/SPX 60日",  "国外", sox_spx_full,    sox_spx_full > 0.0,    "%",  "> 0% (制造出口强)", 0.0, "gt", 100.0, 2, None),
        ]

        a_sig_cols = {}
        a_obs = []
        for oid, oname, osrc, raw_s, cond_s, unit, ttxt, tnum, pdir, sc, dec, aux in a_specs:
            a_sig_cols[oid] = np.where(raw_s.reindex(a_days).notna(), cond_s.reindex(a_days).astype(float), np.nan)
            a_obs.append(_pack_observable(oid, oname, osrc, raw_s, cond_s, unit, ttxt, tnum, pdir, a_days, sc, dec, aux_spec=aux, warmup_idx=a_warm_idx))

        a_score = pd.DataFrame(a_sig_cols, index=a_days).mean(axis=1) * 100.0
        a_ma20_full = px_a_full.rolling(20, min_periods=10).mean()
        a_ma60_full = px_a_full.rolling(60, min_periods=20).mean()
        a_vol20 = (px_a_full.pct_change().rolling(20).std() * np.sqrt(252)).reindex(a_days)
        a_rsi = calc_rsi(px_a_full, 14).reindex(a_days)
        a_bias = ((px_a_full / a_ma20_full - 1.0) * 100.0).reindex(a_days)
        last_a = a_days[-1].date().isoformat()

        a_engines = _build_engine_bundle(
            px_a,
            a_score,
            pd.DataFrame({o["id"]: o["soft_series"] for o in a_obs}, index=a_days).mean(axis=1),
            pd.DataFrame({o["id"]: o["rank_series"] for o in a_obs}, index=a_days).mean(axis=1),
            pd.DataFrame({o["id"]: o["rank756_series"] for o in a_obs}, index=a_days).mean(axis=1),
            a_days,
            "2021-12-31",
            "2022-01-01",
            last_a,
            clip_oil=False,
            vol20=a_vol20,
            blackswan_d=bs_a,
            ma20_in=a_ma20_full,
            ma60_in=a_ma60_full,
        )
        # 追加 A股 辅盘参考观测点（严格不计入综合分，包含波动收敛 + 风格 + 资金面 + 估值/杠杆锚，在 engines 计算完成后追加）
        hs300_ret_full = hs300_full.pct_change()
        cn_vol_cool_full = (hs300_ret_full.rolling(20, min_periods=10).std() / hs300_ret_full.rolling(60, min_periods=30).std()) - 1.0
        zz1000_a = dom_raw["ZZ1000_CLOSE"].reindex(a_days)
        style_a = (zz1000_a / hs300_a) / (zz1000_a / hs300_a).rolling(60, min_periods=30).mean() - 1.0
        fdr_a = dom_raw["FDR007"].ffill().reindex(a_days)
        fdr_dev_a = fdr_a / fdr_a.rolling(60, min_periods=30).mean() - 1.0
        margin_sh_a = dom_raw["MARGIN_SH"].dropna().shift(1).reindex(dom_raw.index).ffill().reindex(a_days)
        margin_dev_a = margin_sh_a / margin_sh_a.rolling(20, min_periods=10).mean() - 1.0
        a_obs.extend([
            _pack_observable("cn_vol_cool_ref", "波动收敛 Vol20/Vol60 偏离", "国内", cn_vol_cool_full, cn_vol_cool_full < 0.0, "%", "< 0% (波动收敛)", 0.0, "lt", a_days, 100.0, 2, aux_only=True, warmup_idx=a_warm_idx),
            _pack_observable("hs300_style_ref", "大盘风格 ZZ1000/HS300 偏离MA60", "国内", style_a, style_a < 0.0, "%", "< 0% (大盘占优)", 0.0, "lt", a_days, 100.0, 2, aux_only=True),
            _pack_observable("fdr007_ref", "银行间 FDR007 偏离MA60", "国内", fdr_dev_a, fdr_dev_a < 0.0, "%", "< 0% (资金宽松)", 0.0, "lt", a_days, 100.0, 2, aux_only=True),
            _pack_observable("cn_ebs", "A股股债利差 ERP (估值锚)", "国内", cn_ebs_full, cn_ebs_full > 5.5, "%", "> 5.5% (历史低估)", 5.5, "gt", a_days, 1.0, 2, aux_only=True, warmup_idx=a_warm_idx),
            _pack_observable("margin_mom", "沪市两融余额 偏离MA20", "国内", margin_dev_a, margin_dev_a > 0.0, "%", "> 0% (杠杆净流入)", 0.0, "gt", a_days, 100.0, 2, aux_only=True),
        ])
        a_smart_pos = pd.Series(a_engines["smart"]["pos"], index=a_days, dtype=float) / 100.0
        _, a_trip = apply_euphoria_trim(a_smart_pos, px_a, 80.0, 0.12, 0.5)
        a_pos_vt = pd.Series(a_engines["smart"]["pos_vt"], index=a_days, dtype=float) / 100.0

        assets["CSI300_ETF"] = {
            "code": "510300.SS",
            "name": "A股 (沪深300ETF · 6维正交 M3)",
            "short_name": "A股 510300",
            "dims": len(a_specs),
            "dates": [d.strftime("%Y-%m-%d") for d in a_days],
            "price": _clean_list(px_a, 3),
            "ma20": _clean_list(a_ma20_full.reindex(a_days), 3),
            "ma60": _clean_list(a_ma60_full.reindex(a_days), 3),
            "score": a_engines["smart"]["score"],
            "pos": a_engines["smart"]["pos"],
            "pos_vt": a_engines["smart"]["pos_vt"],
            "rsi14": _clean_list(a_rsi, 1),
            "bias20": _clean_list(a_bias, 2),
            "guidance": ASSET_GUIDANCE["CSI300_ETF"],
            "latest": {
                "date": last_a,
                "price": round(float(px_a.iloc[-1]), 3),
                "chg1d": round(float(px_a.pct_change().iloc[-1] * 100.0), 2),
                "score": round(float(a_engines["smart"]["score"][-1] or 0.0), 1),
                "pos": int(round(float(a_smart_pos.iloc[-1] * 100.0))),
                "pos_vt": int(round(float(a_pos_vt.iloc[-1] * 100.0))),
                "stop_state": int(a_engines["smart"]["stop_state"][-1]),
                "stop_px": a_engines["smart"]["stop_px"][-1],
                "rsi14": round(float(a_rsi.iloc[-1]), 1),
                "bias20": round(float(a_bias.iloc[-1]), 2),
                "vol20": round(float(a_vol20.iloc[-1] * 100.0), 1),
                "euphoria_tripped": bool(a_trip.iloc[-1]),
                "is_midweek": bool(a_days[-1].weekday() < 4),
                "fuse_note": f"v5.1 统一3档 + 两段止损 | 超买阀(50%):{'已触发' if a_trip.iloc[-1] else '正常'} | 背景ERP={cn_ebs_a.iloc[-1]:.2f}%, PE中位={cn_pe_a.iloc[-1]:.1f}",
            },
            "observables": a_obs,
            "engines": a_engines,
            "backtest": a_engines["smart"]["backtest"],
        }

    # -------------------- 通用海外交易日主索引 (2008-01-02 起 · 含 2004-2007 完整756日预热) --------------------
    us_warm_idx = ovs_raw.index[ovs_raw["SPX"].notna()]
    us_days = us_warm_idx[us_warm_idx >= "2008-01-02"]
    last_us = us_days[-1].date().isoformat()
    bs_us = blackswan_all.reindex(us_days).fillna(False)

    def build_overseas_asset(
        key: str,
        code: str,
        name: str,
        short_name: str,
        obs_specs: List[tuple],
        use_blackswan_lock: bool = True,
        aux_obs_specs: List[tuple] | None = None,
    ) -> None:
        px_full = (oil_clean if key == "OIL" else ovs[key]).reindex(us_warm_idx)
        px = px_full.reindex(us_days)
        sig_cols = {}
        obs_list = []
        for oid, oname, raw_s, cond_s, unit, ttxt, tnum, pdir, sc, dec, aux in obs_specs:
            sig_cols[oid] = np.where(raw_s.reindex(us_days).notna(), cond_s.reindex(us_days).astype(float), np.nan)
            obs_list.append(_pack_observable(oid, oname, "国外", raw_s, cond_s, unit, ttxt, tnum, pdir, us_days, sc, dec, aux_spec=aux, aux_only=False, warmup_idx=us_warm_idx))

        score = pd.DataFrame(sig_cols, index=us_days).mean(axis=1) * 100.0
        ma20_full = px_full.rolling(20, min_periods=10).mean()
        ma60_full = px_full.rolling(60, min_periods=20).mean()
        vol20 = (px_full.pct_change().rolling(20).std() * np.sqrt(252)).reindex(us_days)
        clip_o = key == "OIL"

        engines = _build_engine_bundle(
            px,
            score,
            pd.DataFrame({o["id"]: o["soft_series"] for o in obs_list}, index=us_days).mean(axis=1),
            pd.DataFrame({o["id"]: o["rank_series"] for o in obs_list}, index=us_days).mean(axis=1),
            pd.DataFrame({o["id"]: o["rank756_series"] for o in obs_list}, index=us_days).mean(axis=1),
            us_days,
            "2021-12-31",
            "2022-01-01",
            last_us,
            clip_oil=clip_o,
            vol20=vol20,
            blackswan_d=bs_us if use_blackswan_lock else None,
            ma20_in=ma20_full,
            ma60_in=ma60_full,
        )
        smart_pos = pd.Series(engines["smart"]["pos"], index=us_days, dtype=float) / 100.0
        _, trip = apply_euphoria_trim(smart_pos, px, 80.0, 0.12, 0.5)
        pos_vt = pd.Series(engines["smart"]["pos_vt"], index=us_days, dtype=float) / 100.0
        rsi = calc_rsi(px_full, 14).reindex(us_days)
        bias = ((px_full / ma20_full - 1.0) * 100.0).reindex(us_days)

        # 追加辅盘参考观测点（严格不计入综合分，仅展示与画图供人工判断）
        if aux_obs_specs:
            for oid, oname, raw_s, cond_s, unit, ttxt, tnum, pdir, sc, dec in aux_obs_specs:
                obs_list.append(_pack_observable(oid, oname, "国外", raw_s, cond_s, unit, ttxt, tnum, pdir, us_days, sc, dec, aux_only=True, warmup_idx=us_warm_idx))

        assets[key] = {
            "code": code,
            "name": name,
            "short_name": short_name,
            "dims": len(obs_specs),
            "dates": [d.strftime("%Y-%m-%d") for d in us_days],
            "price": _clean_list(px, 2),
            "ma20": _clean_list(ma20_full.reindex(us_days), 2),
            "ma60": _clean_list(ma60_full.reindex(us_days), 2),
            "score": engines["smart"]["score"],
            "pos": engines["smart"]["pos"],
            "pos_vt": engines["smart"]["pos_vt"],
            "rsi14": _clean_list(rsi, 1),
            "bias20": _clean_list(bias, 2),
            "guidance": ASSET_GUIDANCE.get(key, {}),
            "latest": {
                "date": last_us,
                "price": round(float(px.iloc[-1]), 2),
                "chg1d": round(float(px.pct_change().iloc[-1] * 100.0), 2),
                "score": round(float(engines["smart"]["score"][-1] or 0.0), 1),
                "pos": int(round(float(smart_pos.iloc[-1] * 100.0))),
                "pos_vt": int(round(float(pos_vt.iloc[-1] * 100.0))),
                "stop_state": int(engines["smart"]["stop_state"][-1]),
                "stop_px": engines["smart"]["stop_px"][-1],
                "rsi14": round(float(rsi.iloc[-1]), 1),
                "bias20": round(float(bias.iloc[-1]), 2),
                "vol20": round(float(vol20.iloc[-1] * 100.0), 1),
                "euphoria_tripped": bool(trip.iloc[-1]),
                "is_midweek": bool(us_days[-1].weekday() < 4),
                "fuse_note": f"v5.1 统一3档 + 两段止损 + 超买减半(50%){' + 黑天鹅锁' if use_blackswan_lock else '（避险豁免黑天鹅锁）'}",
            },
            "observables": obs_list,
            "engines": engines,
            "backtest": engines["smart"]["backtest"],
        }

    # ==================== 2. 美股 (纳斯达克100 · C3_allstar 7维正交) ====================
    build_overseas_asset(
        "NDX", "^NDX", "美股 (纳斯达克100 · 7维正交 C3)", "纳斯达克 NDX",
        [
            ("spy_rsp_lt", "市场广度 SPY/RSP 60日",       spy_rsp_td,      spy_rsp_td < 0.0,        "%", "< 0% (广度健康)", 0.0,  "lt", 100.0, 2, None),
            ("cu_au",      "铜金比 COPPER/GOLD 60日",     cu_au_td,        cu_au_td > 0.0,          "%", "> 0% (增长景气)", 0.0,  "gt", 100.0, 2, None),
            ("real10",     "10Y 美债实际利率 60日 (T-1)",  real10_chg60_td, real10_chg60_td < 0.20,  "%", "< +0.20%",        0.20, "lt", 1.0,   2, None),
            ("net_liq",    "美联储净流动性 60日变动",       net_liq_chg60_td,net_liq_chg60_td > -0.02,"%", "> -2%",           -2.0, "gt", 100.0, 2, None),
            ("us_m2_acc",  "美国M2 60日二阶加速 (+55d)",   us_m2_acc_td,    us_m2_acc_td > 0.0,      "%", "> 0% (扩张加速)", 0.0,  "gt", 100.0, 2, None),
            ("move",       "债市波动 MOVE 偏离 MA60",     move_dev_td,     move_dev_td < 0.0,       "%", "< 0% (债市平稳)", 0.0,  "lt", 100.0, 2, None),
            ("vix_dev",    "股市波动 VIX 偏离 MA60",      vix_dev_td,      vix_dev_td < 0.0,        "%", "< 0% (波动收敛)", 0.0,  "lt", 100.0, 2, None),
        ],
        use_blackswan_lock=True,
        aux_obs_specs=[
            ("eem_spy_ref",  "新兴/美股 EEM/SPY 60日",     eem_spy_td,  eem_spy_td > 0.0,  "%",  "> 0% (全球外溢)", 0.0, "gt", 100.0, 2),
            ("vix_term_ref", "期权期限 VIX/VIX3M 结构",    vix_term_td, vix_term_td < 1.0, "比", "< 1.0 (正向稳态)", 1.0, "lt", 1.0,   3),
            ("ndx_spx",      "科技领涨度 NDX/SPX 60日",    ndx_spx_td,  ndx_spx_td > 0.0,  "%",  "> 0% (本土科技强)", 0.0, "gt", 100.0, 2),
            ("hyg_ief_ref",  "高收益信用 HYG/IEF 60日",    hyg_ief_td,  hyg_ief_td > 0.0,  "%",  "> 0% (信用健康)", 0.0, "gt", 100.0, 2),
        ],
    )

    # ==================== 3. 黄金 (GC=F · v5.1 6维纯样本内正交，核心保持不变) ====================
    build_overseas_asset(
        "GOLD", "GC=F", "黄金 (COMEX · v5.1 6维正交)", "黄金 GC=F",
        [
            ("iwm_spy_inv", "小盘逆向避险 IWM/SPY 60日", iwm_spy_mom60, iwm_spy_mom60 < 0.0, "%", "< 0% (小盘弱避险)", 0.0, "lt", 100.0, 2, None),
            ("us_m2", "美国广义货币 M2 60日", m2_chg60, m2_chg60 > 0.0, "%", "> 0% (货币超发)", 0.0, "gt", 100.0, 2, None),
            ("gdx_gld", "金矿股/黄金 GDX/GLD 偏离MA60", gdx_gld_dev, gdx_gld_dev > 0.0, "%", "> 0% (金矿领先)", 0.0, "gt", 100.0, 2, None),
            ("real10", "10Y 实际利率 60日变动", real10_chg60, (real10_chg60 < 0.0) | (dxy_mom60 < 0.0), "%", "< 0 或美元走弱", 0.0, "lt", 1.0, 2, (dxy_mom60, 0.0, "lt", 100.0)),
            ("net_liq", "美联储净流动性 60日变动", net_liq_chg60, net_liq_chg60 > 0.0, "%", "> 0% (放水周期)", 0.0, "gt", 100.0, 2, None),
            ("crack_z", "汽油裂解价差 1年Z值", crack_z, crack_z < 0.0, "σ", "< 0 (需求降温)", 0.0, "lt", 1.0, 2, None),
        ],
        use_blackswan_lock=False,
        aux_obs_specs=[
            ("gold_silver_ref", "金银比 GLD/SLV 偏离年均值",   gold_silver_z,   gold_silver_z > 0.0,   "%", "> 0% (避险主导)", 0.0, "gt", 100.0, 2),
            ("t10y2y_ref",      "美债曲线 T10Y2Y 60日 (T-1)", t10y2y_chg60_td, t10y2y_chg60_td > 0.0, "%", "> 0% (曲线趋陡)", 0.0, "gt", 1.0,   2),
            ("dxy_mom",         "美元指数 DXY 60日变动",       dxy_mom60,       dxy_mom60 < 0.0,       "%", "< 0% (美元走弱)", 0.0, "lt", 100.0, 2),
            ("move_up_ref",     "债市避险 MOVE 偏离MA60",      move_dev,        move_dev > 0.0,        "%", "> 0% (债市动荡)", 0.0, "gt", 100.0, 2),
        ],
    )

    # ==================== 4. 原油 (CL=F · v5.1 8维纯样本内正交，核心保持不变) ====================
    build_overseas_asset(
        "OIL", "CL=F", "原油 (WTI · v5.1 8维正交)", "原油 WTI",
        [
            ("sox_spx", "费城半导体/标普 SOX/SPX 60日", sox_spx_rel60, sox_spx_rel60 > 0.0, "%", "> 0% (制造景气)", 0.0, "gt", 100.0, 2, None),
            ("xop_oil", "油气股/油价 XOP/OIL 60日", xop_oil_mom60, xop_oil_mom60 > 0.0, "%", "> 0% (权益领先)", 0.0, "gt", 100.0, 2, None),
            ("diesel_crack", "柴油裂解价差 偏离MA120", diesel_dev, diesel_dev > 0.0, "%", "> 0% (货运景气)", 0.0, "gt", 100.0, 2, None),
            ("nfci", "芝加哥金融条件 NFCI 60日", nfci_chg60, nfci_chg60 < 0.0, "点", "< 0 (金融宽松)", 0.0, "lt", 1.0, 3, None),
            ("net_liq", "美联储净流动性 60日变动", net_liq_chg60, net_liq_chg60 > 0.0, "%", "> 0%", 0.0, "gt", 100.0, 2, None),
            ("rbob_crack", "汽油裂解价差 1年Z值", crack_z, crack_z > 0.0, "σ", "> 0 (出行景气)", 0.0, "gt", 1.0, 2, None),
            ("dxy", "美元指数 DXY 60日变动", dxy_mom60, dxy_mom60 < 0.0, "%", "< 0% (弱美元)", 0.0, "lt", 100.0, 2, None),
            ("us_m2", "美国广义货币 M2 60日", m2_chg60, m2_chg60 > 0.0, "%", "> 0% (货币扩张)", 0.0, "gt", 100.0, 2, None),
        ],
        use_blackswan_lock=True,
        aux_obs_specs=[
            ("uso_usl",       "原油期限结构 USO/USL 60日", uso_usl_mom60, uso_usl_mom60 > 0.0, "%", "> 0% (现货紧缺)", 0.0, "gt", 100.0, 2),
            ("oil_mom60_ref", "WTI油价 60日中期动量",      oil_mom60,     oil_mom60 > 0.0,     "%", "> 0% (趋势顺风)", 0.0, "gt", 100.0, 2),
            ("spy_rsp_ref",   "实体广度 SPY/RSP 60日",     spy_rsp_td,    spy_rsp_td < 0.0,    "%", "< 0% (实体占优)", 0.0, "lt", 100.0, 2),
            ("hyg_ief_ref",   "高收益信用 HYG/IEF 60日",   hyg_ief_td,    hyg_ief_td > 0.0,    "%", "> 0% (信用健康)", 0.0, "gt", 100.0, 2),
        ],
    )

    # ==================== 5. A股热门行业轮动 (12行业 Top3 · v5.2 宏观总阀+主线强度 · 2015起) ====================
    sec_path = data_dir / "a_share_sectors_data.csv"
    sec_raw = pd.read_csv(sec_path, index_col=0, parse_dates=True).sort_index() if sec_path.exists() else pd.DataFrame()
    if not sec_raw.empty and "CSI300_ETF" in assets and not dom_raw.empty:
        avail_cn = [k for k in CN_SECTOR_META if f"{k}_CLOSE" in sec_raw.columns]
        if len(avail_cn) >= 3:
            a_rot_days = a_days[a_days >= "2015-01-05"]
            px_cn_sec = pd.DataFrame({k: sec_raw[f"{k}_CLOSE"].reindex(a_rot_days).ffill() for k in avail_cn}, index=a_rot_days)
            copper_mom60 = ovs["COPPER"] / ovs["COPPER"].shift(60) - 1.0
            gold_mom60 = ovs["GOLD"] / ovs["GOLD"].shift(60) - 1.0
            cn10y_a = dom_raw["CN10Y"].ffill().reindex(a_rot_days)
            cn10y_chg60 = cn10y_a - cn10y_a.shift(60)
            r10_a = _align_asof_lag1(real10_chg60, a_rot_days)
            dxy_a = _align_asof_lag1(dxy_mom60, a_rot_days)
            cop_a = _align_asof_lag1(copper_mom60, a_rot_days)
            gld_a = _align_asof_lag1(gold_mom60, a_rot_days)
            oil_a = _align_asof_lag1(oil_mom60, a_rot_days)
            sox_a = _align_asof_lag1(sox_spx_rel60, a_rot_days)

            R_cn = {
                "rmb_up":    _rank756_simple(rmb_dev, "lt", a_rot_days),
                "m2_up":     _rank756_simple(m2_a_chg, "gt", a_rot_days),
                "nfci_dn":   _rank756_simple(nfci_a_chg, "lt", a_rot_days),
                "liq_up":    _rank756_simple(nl_a_chg, "gt", a_rot_days),
                "r10_dn":    _rank756_simple(r10_a, "lt", a_rot_days),
                "dxy_dn":    _rank756_simple(dxy_a, "lt", a_rot_days),
                "copper_up": _rank756_simple(cop_a, "gt", a_rot_days),
                "gold_up":   _rank756_simple(gld_a, "gt", a_rot_days),
                "oil_up":    _rank756_simple(oil_a, "gt", a_rot_days),
                "sox_up":    _rank756_simple(sox_a, "gt", a_rot_days),
                "cn10y_dn":  _rank756_simple(cn10y_chg60, "lt", a_rot_days),
                "cn10y_up":  _rank756_simple(cn10y_chg60, "gt", a_rot_days),
                "fdr_dn":    _rank756_simple(fdr_dev_a, "lt", a_rot_days),
                "small_up":  _rank756_simple(style_a, "gt", a_rot_days),
                "large_up":  _rank756_simple(style_a, "lt", a_rot_days),
                "vol_up":    _rank756_simple(vol_ratio_a, "gt", a_rot_days),
                "margin_up": _rank756_simple(margin_dev_a, "gt", a_rot_days),
            }
            mf_cn = pd.DataFrame(
                {k: pd.concat([R_cn[f] for f in CN_SECTOR_META[k]["drivers"]], axis=1).mean(axis=1) for k in avail_cn},
                index=a_rot_days,
            )
            a_broad_sc = pd.Series(assets["CSI300_ETF"]["engines"]["smart"]["score"], index=a_days, dtype=float).reindex(a_rot_days)
            a_broad_pos = (pd.Series(assets["CSI300_ETF"]["engines"]["smart"]["pos"], index=a_days, dtype=float) / 100.0).reindex(a_rot_days)
            a_broad_pos_m = (pd.Series(assets["CSI300_ETF"]["engines"]["smart"]["pos_ma20"], index=a_days, dtype=float) / 100.0).reindex(a_rot_days)
            a_broad_pos_st = (pd.Series(assets["CSI300_ETF"]["engines"]["smart"]["pos_st"], index=a_days, dtype=float) / 100.0).reindex(a_rot_days)
            a_broad_pos_mst = (pd.Series(assets["CSI300_ETF"]["engines"]["smart"]["pos_ma20_st"], index=a_days, dtype=float) / 100.0).reindex(a_rot_days)
            assets["CN_ROTATION"] = _build_rotation_asset(
                "CN_ROTATION",
                "CN-TOP3",
                "A股热门行业轮动 (12行业Top3 · v5.3 宏观总阀)",
                "A股轮动",
                "沪深300",
                "国内",
                px_cn_sec,
                hs300_a.reindex(a_rot_days),
                mf_cn,
                a_broad_sc,
                a_broad_pos,
                bs_a.reindex(a_rot_days),
                CN_SECTOR_META,
                broad_pos_ma20=a_broad_pos_m,
                broad_pos_st=a_broad_pos_st,
                broad_pos_ma20_st=a_broad_pos_mst,
            )

    # ==================== 6. 美股热门行业轮动 (10行业 Top3 · v5.2 宏观总阀+主线强度 · 2015起) ====================
    avail_us = [k for k in US_SECTOR_META if k in ovs.columns]
    if len(avail_us) >= 3 and "NDX" in assets:
        us_rot_days = us_days[us_days >= "2015-01-02"]
        px_us_sec = ovs[avail_us].reindex(us_rot_days)
        spx_px = ovs["SPX"].reindex(us_rot_days)
        ndx_px = ovs["NDX"].reindex(us_rot_days)
        dgs10_chg60 = ovs["DGS10"] - ovs["DGS10"].shift(60)
        t10y2y_chg60 = ovs["T10Y2Y"] - ovs["T10Y2Y"].shift(60)
        t5yifr_chg60 = ovs["T5YIFR"] - ovs["T5YIFR"].shift(60)
        copper_mom60_u = ovs["COPPER"] / ovs["COPPER"].shift(60) - 1.0
        gold_mom60_u = ovs["GOLD"] / ovs["GOLD"].shift(60) - 1.0
        hyg_ief_u = (ovs["HYG"] / ovs["IEF"]) / (ovs["HYG"] / ovs["IEF"]).shift(60) - 1.0

        R_us = {
            "real10_dn": _rank756_simple(real10_chg60, "lt", us_rot_days),
            "real10_up": _rank756_simple(real10_chg60, "gt", us_rot_days),
            "dgs10_dn":  _rank756_simple(dgs10_chg60, "lt", us_rot_days),
            "dgs10_up":  _rank756_simple(dgs10_chg60, "gt", us_rot_days),
            "curve_up":  _rank756_simple(t10y2y_chg60, "gt", us_rot_days),
            "liq_up":    _rank756_simple(net_liq_chg60, "gt", us_rot_days),
            "m2_up":     _rank756_simple(m2_chg60, "gt", us_rot_days),
            "nfci_dn":   _rank756_simple(nfci_chg60, "lt", us_rot_days),
            "move_dn":   _rank756_simple(move_dev, "lt", us_rot_days),
            "dxy_dn":    _rank756_simple(dxy_mom60, "lt", us_rot_days),
            "risk_on":   _rank756_simple(iwm_spy_mom60, "gt", us_rot_days),
            "risk_off":  _rank756_simple(iwm_spy_mom60, "lt", us_rot_days),
            "credit_ok": _rank756_simple(hyg_ief_u, "gt", us_rot_days),
            "copper_up": _rank756_simple(copper_mom60_u, "gt", us_rot_days),
            "gold_up":   _rank756_simple(gold_mom60_u, "gt", us_rot_days),
            "oil_up":    _rank756_simple(oil_mom60, "gt", us_rot_days),
            "infl_up":   _rank756_simple(t5yifr_chg60, "gt", us_rot_days),
            "diesel_up": _rank756_simple(diesel_dev, "gt", us_rot_days),
        }
        mf_us = pd.DataFrame(
            {k: pd.concat([R_us[f] for f in US_SECTOR_META[k]["drivers"]], axis=1).mean(axis=1) for k in avail_us},
            index=us_rot_days,
        )
        us_broad_sc = pd.Series(assets["NDX"]["engines"]["smart"]["score"], index=us_days, dtype=float).reindex(us_rot_days)
        us_broad_pos = (pd.Series(assets["NDX"]["engines"]["smart"]["pos"], index=us_days, dtype=float) / 100.0).reindex(us_rot_days)
        us_broad_pos_m = (pd.Series(assets["NDX"]["engines"]["smart"]["pos_ma20"], index=us_days, dtype=float) / 100.0).reindex(us_rot_days)
        us_broad_pos_st = (pd.Series(assets["NDX"]["engines"]["smart"]["pos_st"], index=us_days, dtype=float) / 100.0).reindex(us_rot_days)
        us_broad_pos_mst = (pd.Series(assets["NDX"]["engines"]["smart"]["pos_ma20_st"], index=us_days, dtype=float) / 100.0).reindex(us_rot_days)
        assets["US_ROTATION"] = _build_rotation_asset(
            "US_ROTATION",
            "US-TOP3",
            "美股热门行业轮动 (10行业Top3 · v5.3 宏观总阀)",
            "美股轮动",
            "标普500",
            "国外",
            px_us_sec,
            spx_px,
            mf_us,
            us_broad_sc,
            us_broad_pos,
            bs_us.reindex(us_rot_days),
            US_SECTOR_META,
            broad_pos_ma20=us_broad_pos_m,
            broad_pos_st=us_broad_pos_st,
            broad_pos_ma20_st=us_broad_pos_mst,
        )

    sofr_valid = sofr_iorb_bp.dropna()
    ccc_valid = ccc_chg60.dropna()
    hyg_valid = hyg_ief_chg60.dropna()
    sofr_latest = float(sofr_valid.iloc[-1]) if len(sofr_valid) else 0.0
    ccc_latest = float(ccc_valid.iloc[-1]) if len(ccc_valid) else 0.0
    sofr_alarm = bool(sofr_latest > 10.0)
    ccc_alarm = bool(ccc_latest > 2.0) if len(ccc_valid) else bool(len(hyg_valid) and float(hyg_valid.iloc[-1]) < -5.0)

    port_asset = _build_portfolio_asset(assets, dom_raw=dom_raw)
    if port_asset is not None:
        assets["PORTFOLIO"] = port_asset

    fresh_global = _attach_freshness_metadata(assets, dom_raw, ovs_raw, sec_raw)

    fx_usdcnh = None
    if "USDCNH" in ovs.columns and ovs["USDCNH"].notna().any():
        fx_usdcnh = round(float(ovs["USDCNH"].dropna().iloc[-1]), 4)
    etf511260_px = None
    if not dom_raw.empty and "ETF511260_CLOSE" in dom_raw.columns and dom_raw["ETF511260_CLOSE"].notna().any():
        etf511260_px = round(float(dom_raw["ETF511260_CLOSE"].dropna().iloc[-1]), 3)

    return {
        "meta": {
            "version": "v5.7",
            "schema_ver": 57,
            "domestic_last": dom_last,
            "overseas_last": ovs_last,
            "fx_usdcnh": fx_usdcnh,
            "etf511260_px": etf511260_px,
            "fresh_summary": fresh_global,
            "alerts": {
                "sofr_iorb_bp": round(sofr_latest, 1),
                "sofr_alarm": sofr_alarm,
                "ccc_chg60": round(ccc_latest, 2),
                "ccc_alarm": ccc_alarm,
                "blackswan_lock": bool(sofr_alarm and ccc_alarm),
            },
        },
        "assets": assets,
    }
