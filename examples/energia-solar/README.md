# Dashboard sugerida de energia solar

Esta interface opcional reúne uma usina e seus microinversores SAJ M2 em um painel do Home Assistant. O topo mostra a potência da usina. Cada item da lista `inverters` cria um cartão e uma opção no seletor de histórico. O exemplo usa dois aparelhos fictícios, cada um com quatro entradas fotovoltaicas.

![Prévia ilustrativa com dois microinversores e dados simulados](previa.png)

## 1. Identifique os sensores

Instale e configure a integração SAJ IOP Solar deste repositório (versão 0.3.0 para o histórico detalhado). Em **Configurações → Dispositivos e serviços → SAJ IOP Solar**, abra a usina e cada microinversor. Copie o **ID da entidade** nas configurações de cada sensor. Os nomes do exemplo são fictícios e precisam ser substituídos.

| Campo no exemplo | Entidade da sua instalação |
| --- | --- |
| `plant_power` | Potência total da usina |
| `plant_today` | Energia gerada pela usina hoje |
| `plant_total` | Energia total produzida pela usina desde o início |
| `title` | Nome de exibição à sua escolha para o microinversor |
| `power` e `energy` | Potência e energia de hoje **daquele microinversor** |
| `panels` | Quatro sensores do mesmo aparelho, na ordem PV1, PV2, PV3 e PV4 |
| `note` | Texto opcional de anotação manual no cartão do aparelho |

## 2. Registre o cartão

1. Baixe o [arquivo JavaScript do cartão](saj-solar-card.js) usando o botão **Download raw file** do GitHub. Copie-o para `/config/www/saj-solar-card.js` no Home Assistant. Se criar a pasta `www` pela primeira vez, reinicie o Home Assistant.
2. Com uma conta administradora, abra **Configurações → Dashboards → ⋮ → Recursos**. Se a opção estiver oculta, ative o **Modo avançado** no seu perfil.
3. Adicione o recurso `/local/saj-solar-card.js` como **Módulo JavaScript**. Quem gerencia os recursos em YAML pode cadastrar a mesma URL com `type: module`. [Registro de recursos no Home Assistant](https://contributors.home-assistant.io/frontend/custom-ui/resources/)

## 3. Aplique o exemplo

1. Em **Configurações → Dashboards**, adicione uma dashboard nova e vazia com o título **Energia solar**. Marque a opção de exibi-la na barra lateral se desejar. [Criação de dashboards](https://www.home-assistant.io/dashboards/dashboards/)
2. Abra **essa nova dashboard** e selecione **Editar dashboard → ⋮ → Editor de configuração RAW**. Cole o [exemplo completo em YAML](dashboard.yaml). O editor RAW substitui o conteúdo da dashboard que estiver aberta.
3. Troque os IDs fictícios pelos que copiou. Para **um aparelho**, mantenha apenas o primeiro item de `inverters`. Para **três ou mais**, duplique o bloco que começa com `- title:` uma vez por aparelho. Os três sensores da usina aparecem uma única vez.
4. Salve e recarregue a página. Confira a potência da usina, o horário da última leitura de cada aparelho e a lista do seletor **Histórico detalhado**.

Para atualizar o cartão, substitua o arquivo em `www`, altere a URL do recurso para uma versão como `/local/saj-solar-card.js?v=2` e recarregue a página. O cartão é instalado separadamente da integração Python distribuída pelo HACS.

## Como ler o painel

**Dia**, **Semana**, **Mês** e **Acumulado** usam as estatísticas de energia da usina gravadas pelo Recorder do Home Assistant. Mantenha os dois sensores de energia da usina incluídos na gravação. Hachuras indicam intervalos sem registros. No mês atual, o painel também consulta o contador mensal da SAJ e identifica divergências em relação à soma das barras.

Em **Histórico detalhado**, escolha o dia e o microinversor. O gráfico e a tabela mostram as leituras disponíveis por entrada em watts, volts e amperes. A energia por entrada em kWh é estimada entre amostras consecutivas de potência. Dias anteriores consultados com dados são arquivados localmente pela integração. A identificação PV1–PV4 segue as entradas elétricas do aparelho; a correspondência com cada placa no telhado depende da instalação.
